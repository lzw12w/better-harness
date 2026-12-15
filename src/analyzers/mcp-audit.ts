import type { CollectedHarnessData } from "../adapters/index.js";
import type {
  AgentId,
  McpAuditReport,
  McpGrade,
  McpServerAuditEntry,
  McpServerConfig,
} from "../types.js";
import { estimateBytesTokens } from "../utils/tokens.js";

export function analyzeMcpAudit(data: CollectedHarnessData): McpAuditReport {
  const turnsByAgent: Record<AgentId, number> = {
    claude: data.adapters.claude.sessions.reduce((a, s) => a + s.turnCount, 0),
    codex: data.adapters.codex.sessions.reduce((a, s) => a + s.turnCount, 0),
    antigravity: data.adapters.antigravity.sessions.reduce(
      (a, s) => a + s.turnCount,
      0
    ),
  };

  // Index configured MCPs by (agent, name)
  const serverMap = new Map<
    string,
    {
      config: McpServerConfig;
      callCount: number;
      errorCount: number;
      totalResponseChars: number;
      tools: Map<string, number>;
    }
  >();

  for (const agent of ["claude", "codex", "antigravity"] as AgentId[]) {
    for (const cfg of data.adapters[agent].mcpConfigs) {
      const key = `${agent}::${cfg.name}`;
      if (!serverMap.has(key)) {
        serverMap.set(key, {
          config: cfg,
          callCount: 0,
          errorCount: 0,
          totalResponseChars: 0,
          tools: new Map(),
        });
      } else {
        const existing = serverMap.get(key)!;
        if (cfg.schemaTokensEstimate && !existing.config.schemaTokensEstimate) {
          existing.config = cfg;
        }
      }
    }

    for (const s of data.adapters[agent].sessions) {
      for (const tc of s.toolCalls) {
        if (!tc.mcpServer) continue;
        const key = `${agent}::${tc.mcpServer}`;
        let entry = serverMap.get(key);
        if (!entry) {
          entry = {
            config: {
              name: tc.mcpServer,
              agent,
              scope: "dynamic",
            },
            callCount: 0,
            errorCount: 0,
            totalResponseChars: 0,
            tools: new Map(),
          };
          serverMap.set(key, entry);
        }
        entry.callCount++;
        if (tc.isError) entry.errorCount++;
        entry.totalResponseChars += tc.outputChars;
        const toolName = tc.mcpTool || tc.name;
        entry.tools.set(toolName, (entry.tools.get(toolName) ?? 0) + 1);
      }
    }
  }

  const servers: McpServerAuditEntry[] = [];
  let totalSchemaTokensPerTurn = 0;
  let totalEstimatedSchemaTaxTokens = 0;
  let totalEstimatedWasteTokens = 0;
  let zombieCount = 0;
  let lowRoiCount = 0;
  let noisyCount = 0;

  for (const { config, callCount, errorCount, totalResponseChars, tools } of serverMap.values()) {
    const probeStatus =
      config.probeStatus ??
      (config.schemaBytes !== undefined ? "disk-cache" : "estimated");
    let schemaTokensEstimate = config.schemaTokensEstimate ?? 0;
    const schemaEstimated =
      probeStatus !== "probed" && probeStatus !== "disk-cache";
    const toolCount = config.toolCount ?? Math.max(tools.size, 1);

    if (schemaTokensEstimate <= 0) {
      schemaTokensEstimate = config.toolCount ? config.toolCount * 350 : 2000;
    }

    const turnsExposed = turnsByAgent[config.agent] ?? 0;
    const estimatedSchemaTaxTokens = schemaTokensEstimate * turnsExposed;
    const totalResponseTokens = estimateBytesTokens(totalResponseChars);
    const avgResponseTokens =
      callCount > 0 ? Math.round(totalResponseTokens / callCount) : 0;

    let grade: McpGrade = "healthy";
    let estimatedWasteTokens = 0;

    if (callCount === 0) {
      grade = "zombie";
      zombieCount++;
      estimatedWasteTokens = estimatedSchemaTaxTokens;
    } else if (
      estimatedSchemaTaxTokens > 50_000 &&
      (callCount <= 5 ||
        (callCount < 50 && estimatedSchemaTaxTokens > totalResponseTokens * 20))
    ) {
      grade = "low-roi";
      lowRoiCount++;
      estimatedWasteTokens = Math.round(estimatedSchemaTaxTokens * 0.8);
    } else if (avgResponseTokens >= 2000 || totalResponseTokens >= 50_000) {
      grade = "noisy";
      noisyCount++;
      estimatedWasteTokens = Math.round(totalResponseTokens * 0.5);
    }

    // Blended cached/uncached input price ~$0.60 / M tokens
    const estimatedWasteUsd = (estimatedWasteTokens / 1_000_000) * 0.6;

    totalSchemaTokensPerTurn += schemaTokensEstimate;
    totalEstimatedSchemaTaxTokens += estimatedSchemaTaxTokens;
    totalEstimatedWasteTokens += estimatedWasteTokens;

    servers.push({
      name: config.name,
      agent: config.agent,
      scope: config.scope,
      configPath: config.configPath,
      toolCount,
      schemaTokensEstimate,
      schemaEstimated,
      probeStatus,
      probeError: config.probeError,
      heaviestTools: config.heaviestTools,
      turnsExposed,
      estimatedSchemaTaxTokens,
      callCount,
      errorCount,
      totalResponseTokens,
      avgResponseTokens,
      topTools: [...tools.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([name, calls]) => ({ name, calls })),
      grade,
      estimatedWasteTokens,
      estimatedWasteUsd,
    });
  }

  servers.sort((a, b) => {
    const rank = (g: McpGrade) =>
      g === "zombie" ? 0 : g === "low-roi" ? 1 : g === "noisy" ? 2 : 3;
    const rDiff = rank(a.grade) - rank(b.grade);
    if (rDiff !== 0) return rDiff;
    return b.estimatedWasteTokens - a.estimatedWasteTokens;
  });

  return {
    servers,
    totalSchemaTokensPerTurn,
    totalEstimatedSchemaTaxTokens,
    totalEstimatedWasteTokens,
    zombieCount,
    lowRoiCount,
    noisyCount,
  };
}
