import type { CollectedHarnessData } from "../adapters/index.js";
import { fallbackSchemaTokens, isSchemaUnknownPlugin } from "./mcp-audit.js";
import type {
  AgentId,
  DailyBreakdown,
  ExpensiveSessionEntry,
  InstalledSkill,
  McpServerConfig,
  ModelBreakdown,
  ProjectBreakdown,
  SessionRecord,
  StaticContextAgentTax,
  TokenAttributionReport,
  TokenUsage,
  ToolBloatEntry,
} from "../types.js";
import {
  addUsage,
  emptyUsage,
  estimateBytesTokens,
  estimateCostUsd,
} from "../utils/tokens.js";

function computeCacheHitRate(sessions: SessionRecord[]): number | null {
  let cached = 0;
  let totalInput = 0;
  for (const s of sessions) {
    if (!s.hasCacheTelemetry) continue;
    cached += s.usage.cacheReadTokens;
    totalInput +=
      s.usage.inputTokens + s.usage.cacheWriteTokens + s.usage.cacheReadTokens;
  }
  if (totalInput === 0) return null;
  return cached / totalInput;
}

function sessionCacheHitRate(s: SessionRecord): number | null {
  if (!s.hasCacheTelemetry) return null;
  const denom =
    s.usage.inputTokens + s.usage.cacheWriteTokens + s.usage.cacheReadTokens;
  if (denom === 0) return null;
  return s.usage.cacheReadTokens / denom;
}

function estimateMcpTokensForAgent(configs: McpServerConfig[]): number {
  let sum = 0;
  for (const c of configs) {
    if (c.schemaTokensEstimate && c.schemaTokensEstimate > 0) {
      sum += c.schemaTokensEstimate;
    } else if (!isSchemaUnknownPlugin(c)) {
      sum += fallbackSchemaTokens(c);
    }
  }
  return sum;
}

function skillAppliesToAgent(skill: InstalledSkill, agent: AgentId): boolean {
  return skill.mountPaths.some(
    (m) => m.agent === agent || (m.agent === "shared" && agent !== "antigravity")
  );
}

export function analyzeTokenAttribution(
  data: CollectedHarnessData
): TokenAttributionReport {
  const allSessions: SessionRecord[] = [
    ...data.adapters.claude.sessions,
    ...data.adapters.codex.sessions,
    ...data.adapters.antigravity.sessions,
  ];

  const totalUsage = emptyUsage();
  let totalCostUsd = 0;

  const agentBuckets: Record<
    AgentId,
    {
      sessions: SessionRecord[];
      turns: number;
      usage: TokenUsage;
      estimatedCostUsd: number;
    }
  > = {
    claude: { sessions: [], turns: 0, usage: emptyUsage(), estimatedCostUsd: 0 },
    codex: { sessions: [], turns: 0, usage: emptyUsage(), estimatedCostUsd: 0 },
    antigravity: {
      sessions: [],
      turns: 0,
      usage: emptyUsage(),
      estimatedCostUsd: 0,
    },
  };

  const modelMap = new Map<string, ModelBreakdown>();
  const projectMap = new Map<string, ProjectBreakdown>();
  const dayMap = new Map<string, DailyBreakdown>();
  const toolMap = new Map<
    string,
    {
      callCount: number;
      errorCount: number;
      totalOutputChars: number;
      maxOutputChars: number;
    }
  >();

  let compactedSessionsCount = 0;
  let longSessionsCount = 0;
  let estimatedUsageSessions = 0;
  let estimatedUsageCostUsd = 0;
  const expensiveSessions: ExpensiveSessionEntry[] = [];

  for (const s of allSessions) {
    addUsage(totalUsage, s.usage);
    const { costUsd, tier } = estimateCostUsd(s.primaryModel, s.usage, s.effort);
    totalCostUsd += costUsd;

    const ab = agentBuckets[s.agent];
    ab.sessions.push(s);
    ab.turns += s.turnCount;
    addUsage(ab.usage, s.usage);
    ab.estimatedCostUsd += costUsd;

    if (s.usageEstimated) {
      estimatedUsageSessions++;
      estimatedUsageCostUsd += costUsd;
    }
    if (s.compactionCount > 0) compactedSessionsCount++;
    if (s.turnCount >= 30) longSessionsCount++;

    expensiveSessions.push({
      id: s.id,
      agent: s.agent,
      title: s.title || s.id,
      projectPath: s.projectPath,
      primaryModel: s.primaryModel,
      effort: s.effort,
      turnCount: s.turnCount,
      compactionCount: s.compactionCount,
      totalTokens: s.usage.totalTokens,
      estimatedCostUsd: costUsd,
      cacheHitRate: sessionCacheHitRate(s),
    });

    // Model breakdown (prefer turn-level if turns have models, else session-level)
    if (s.turns.length > 0) {
      for (const t of s.turns) {
        const mName = t.model || s.primaryModel || "unknown";
        const key = `${s.agent}::${mName}`;
        const tCost = estimateCostUsd(mName, t.usage, t.effort ?? s.effort);
        let mb = modelMap.get(key);
        if (!mb) {
          mb = {
            model: mName,
            agent: s.agent,
            tier: tCost.tier,
            sessions: 0,
            turns: 0,
            usage: emptyUsage(),
            estimatedCostUsd: 0,
          };
          modelMap.set(key, mb);
        }
        mb.turns++;
        addUsage(mb.usage, t.usage);
        mb.estimatedCostUsd += tCost.costUsd;
      }
      const primaryKey = `${s.agent}::${s.primaryModel || "unknown"}`;
      const pMb = modelMap.get(primaryKey);
      if (pMb) pMb.sessions++;
    } else {
      const mName = s.primaryModel || "unknown";
      const key = `${s.agent}::${mName}`;
      let mb = modelMap.get(key);
      if (!mb) {
        mb = {
          model: mName,
          agent: s.agent,
          tier,
          sessions: 0,
          turns: 0,
          usage: emptyUsage(),
          estimatedCostUsd: 0,
        };
        modelMap.set(key, mb);
      }
      mb.sessions++;
      mb.turns += s.turnCount;
      addUsage(mb.usage, s.usage);
      mb.estimatedCostUsd += costUsd;
    }

    // Project breakdown
    const proj = s.projectPath || "(unknown)";
    let pb = projectMap.get(proj);
    if (!pb) {
      pb = {
        projectPath: proj,
        sessions: 0,
        turns: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      projectMap.set(proj, pb);
    }
    pb.sessions++;
    pb.turns += s.turnCount;
    pb.totalTokens += s.usage.totalTokens;
    pb.estimatedCostUsd += costUsd;

    // Daily breakdown
    const date = new Date(s.updatedAt || s.startedAt || Date.now())
      .toISOString()
      .slice(0, 10);
    let db = dayMap.get(date);
    if (!db) {
      db = {
        date,
        sessions: 0,
        turns: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      dayMap.set(date, db);
    }
    db.sessions++;
    db.turns += s.turnCount;
    db.totalTokens += s.usage.totalTokens;
    db.estimatedCostUsd += costUsd;

    // Tool output bloat
    for (const tc of s.toolCalls) {
      let tb = toolMap.get(tc.name);
      if (!tb) {
        tb = {
          callCount: 0,
          errorCount: 0,
          totalOutputChars: 0,
          maxOutputChars: 0,
        };
        toolMap.set(tc.name, tb);
      }
      tb.callCount++;
      if (tc.isError) tb.errorCount++;
      tb.totalOutputChars += tc.outputChars;
      if (tc.outputChars > tb.maxOutputChars) tb.maxOutputChars = tc.outputChars;
    }
  }

  const byAgent: TokenAttributionReport["byAgent"] = {
    claude: {
      sessions: agentBuckets.claude.sessions.length,
      turns: agentBuckets.claude.turns,
      usage: agentBuckets.claude.usage,
      estimatedCostUsd: agentBuckets.claude.estimatedCostUsd,
      cacheHitRate: computeCacheHitRate(agentBuckets.claude.sessions),
    },
    codex: {
      sessions: agentBuckets.codex.sessions.length,
      turns: agentBuckets.codex.turns,
      usage: agentBuckets.codex.usage,
      estimatedCostUsd: agentBuckets.codex.estimatedCostUsd,
      cacheHitRate: computeCacheHitRate(agentBuckets.codex.sessions),
    },
    antigravity: {
      sessions: agentBuckets.antigravity.sessions.length,
      turns: agentBuckets.antigravity.turns,
      usage: agentBuckets.antigravity.usage,
      estimatedCostUsd: agentBuckets.antigravity.estimatedCostUsd,
      cacheHitRate: computeCacheHitRate(agentBuckets.antigravity.sessions),
    },
  };

  const staticContextTax: StaticContextAgentTax[] = (
    ["claude", "codex", "antigravity"] as AgentId[]
  ).map((agent) => {
    const adapter = data.adapters[agent];
    const turns = byAgent[agent].turns;
    const instructionTokensPerTurn = adapter.contextFiles.reduce(
      (acc, f) => acc + f.tokensEstimate,
      0
    );
    const skillCatalogTokensPerTurn = data.skills
      .filter((sk) => skillAppliesToAgent(sk, agent))
      .reduce((acc, sk) => acc + sk.catalogTokens, 0);
    const mcpSchemaTokensPerTurn = estimateMcpTokensForAgent(adapter.mcpConfigs);
    const totalStaticTokensPerTurn =
      instructionTokensPerTurn + skillCatalogTokensPerTurn + mcpSchemaTokensPerTurn;
    const estimatedRawStaticTokens = totalStaticTokensPerTurn * turns;
    const hitRate = byAgent[agent].cacheHitRate ?? 0.85;
    // Rough blended input price: $3/M fresh, $0.3/M cached
    const effectiveRatePerM = hitRate * 0.3 + (1 - hitRate) * 3.0;
    const estimatedEffectiveStaticCostUsd =
      (estimatedRawStaticTokens / 1_000_000) * effectiveRatePerM;

    return {
      agent,
      turns,
      instructionTokensPerTurn,
      skillCatalogTokensPerTurn,
      mcpSchemaTokensPerTurn,
      totalStaticTokensPerTurn,
      estimatedRawStaticTokens,
      estimatedEffectiveStaticCostUsd,
      contextFiles: adapter.contextFiles,
    };
  });

  const toolBloat: ToolBloatEntry[] = [...toolMap.entries()]
    .map(([toolName, t]) => {
      const estTokens = estimateBytesTokens(t.totalOutputChars);
      return {
        toolName,
        callCount: t.callCount,
        errorCount: t.errorCount,
        errorRate: t.callCount > 0 ? t.errorCount / t.callCount : 0,
        totalOutputChars: t.totalOutputChars,
        estimatedOutputTokens: estTokens,
        avgOutputTokens: t.callCount > 0 ? Math.round(estTokens / t.callCount) : 0,
        maxOutputTokens: estimateBytesTokens(t.maxOutputChars),
      };
    })
    .sort((a, b) => b.estimatedOutputTokens - a.estimatedOutputTokens)
    .slice(0, 15);

  return {
    totalUsage,
    estimatedCostUsd: totalCostUsd,
    cacheHitRate: computeCacheHitRate(allSessions),
    byAgent,
    byModel: [...modelMap.values()]
      .sort((a, b) => b.usage.totalTokens - a.usage.totalTokens)
      .slice(0, 15),
    byProject: [...projectMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, 10),
    byDay: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    staticContextTax,
    toolBloat,
    expensiveSessions: expensiveSessions
      .sort((a, b) => b.totalTokens - a.totalTokens)
      .slice(0, 10),
    compactedSessionsCount,
    longSessionsCount,
    estimatedUsageSessions,
    estimatedUsageCostUsd,
  };
}
