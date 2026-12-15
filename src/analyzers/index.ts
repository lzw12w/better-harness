import path from "node:path";
import { collectHarnessData } from "../adapters/index.js";
import type { AuditOptions, FullAuditReport } from "../types.js";
import { analyzeHabits } from "./habit-miner.js";
import { analyzeMcpAudit } from "./mcp-audit.js";
import { analyzeModelRouting } from "./model-routing.js";
import { buildRecommendations } from "./recommendations.js";
import { analyzeSkillAudit } from "./skill-audit.js";
import { analyzeTokenAttribution } from "./token-attribution.js";

const EXT_TO_LANG: Record<string, string> = {
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".mjs": "JavaScript",
  ".py": "Python",
  ".swift": "Swift",
  ".kt": "Kotlin",
  ".java": "Java",
  ".go": "Go",
  ".rs": "Rust",
  ".md": "Markdown",
  ".json": "JSON",
  ".yaml": "YAML",
  ".yml": "YAML",
  ".toml": "TOML",
  ".sh": "Shell",
  ".zsh": "Shell",
  ".sql": "SQL",
  ".html": "HTML",
  ".css": "CSS",
};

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

  const languageCounts: Record<string, number> = {};
  for (const s of [
    ...data.adapters.claude.sessions,
    ...data.adapters.codex.sessions,
    ...data.adapters.antigravity.sessions,
  ]) {
    for (const tc of s.toolCalls) {
      if (!tc.targetPath) continue;
      const ext = path.extname(tc.targetPath).toLowerCase();
      const lang = EXT_TO_LANG[ext];
      if (lang) {
        languageCounts[lang] = (languageCounts[lang] ?? 0) + 1;
      }
    }
  }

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
    languageCounts: Object.keys(languageCounts).length > 0 ? languageCounts : undefined,
    warnings: data.warnings,
  };
}
