import { collectHarnessData } from "../adapters/index.js";
import type { AuditOptions, FullAuditReport } from "../types.js";
import { analyzeHabits } from "./habit-miner.js";
import { analyzeMcpAudit } from "./mcp-audit.js";
import { analyzeModelRouting } from "./model-routing.js";
import { buildRecommendations } from "./recommendations.js";
import { analyzeSkillAudit } from "./skill-audit.js";
import { analyzeTokenAttribution } from "./token-attribution.js";

export async function runFullAudit(options: AuditOptions): Promise<FullAuditReport> {
  const data = await collectHarnessData(options);

  const tokenAttribution = analyzeTokenAttribution(data);
  const mcpAudit = analyzeMcpAudit(data);
  const skillAudit = analyzeSkillAudit(data);
  const habitMining = analyzeHabits(data, { redact: options.redact });
  const modelRouting = analyzeModelRouting(data, options.days);
  const recommendations = buildRecommendations({
    tokenAttribution,
    mcpAudit,
    skillAudit,
    habitMining,
    modelRouting,
  });

  const totalSessions =
    data.adapters.claude.sessions.length +
    data.adapters.codex.sessions.length +
    data.adapters.antigravity.sessions.length;
  const totalTurns =
    tokenAttribution.byAgent.claude.turns +
    tokenAttribution.byAgent.codex.turns +
    tokenAttribution.byAgent.antigravity.turns;

  const scaleToMonth = options.days > 0 ? 30 / options.days : 1;
  const mcpSkillUsdMonthly =
    recommendations
      .filter((r) => r.category !== "model")
      .reduce((a, r) => a + r.estimatedUsdSavings, 0) * scaleToMonth;

  return {
    generatedAt: new Date().toISOString(),
    windowDays: options.days,
    agents: {
      claude: {
        available: data.adapters.claude.available,
        dataDir: data.adapters.claude.dataDir,
        sessions: data.adapters.claude.sessions.length,
      },
      codex: {
        available: data.adapters.codex.available,
        dataDir: data.adapters.codex.dataDir,
        sessions: data.adapters.codex.sessions.length,
      },
      antigravity: {
        available: data.adapters.antigravity.available,
        dataDir: data.adapters.antigravity.dataDir,
        sessions: data.adapters.antigravity.sessions.length,
      },
    },
    summary: {
      totalSessions,
      totalTurns,
      totalTokens: tokenAttribution.totalUsage.totalTokens,
      estimatedCostUsd: tokenAttribution.estimatedCostUsd,
      cacheHitRate: tokenAttribution.cacheHitRate,
      estimatedMonthlySavingsUsd:
        modelRouting.estimatedMonthlySavingsUsd + mcpSkillUsdMonthly,
    },
    tokenAttribution,
    mcpAudit,
    skillAudit,
    habitMining,
    modelRouting,
    recommendations,
    warnings: data.warnings,
  };
}
