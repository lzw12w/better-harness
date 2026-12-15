import type { AgentId, FullAuditReport } from "../types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/tokens.js";
import {
  buildDataNotes,
  groupUnusedSkills,
  groupWarnings,
  monthlyUsdSavings,
} from "./shared.js";

export type ReportSection = "audit" | "tokens" | "mcp" | "skills" | "habits" | "models";

function mdEscape(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function formatMarkdownReport(
  report: FullAuditReport,
  section: ReportSection = "audit"
): string {
  const lines: string[] = [];
  const showAll = section === "audit";

  lines.push(`# Better Harness Audit Report (${report.windowDays}d)`);
  lines.push("");
  lines.push(
    `- **Generated**: ${report.generatedAt}  `
  );
  lines.push(
    `- **Sessions / Turns**: ${report.summary.totalSessions} sessions, ${report.summary.totalTurns} turns  `
  );
  lines.push(
    `- **Total Tokens**: ${formatTokens(report.summary.totalTokens)} (~${formatUsd(report.summary.estimatedCostUsd)} est.) | **Cache Hit Rate**: ${formatPercent(report.summary.cacheHitRate)}  `
  );
  lines.push(
    `- **Est. Monthly Savings**: ~${formatUsd(report.summary.estimatedMonthlySavingsUsd)}/mo`
  );
  lines.push("");

  if (showAll && report.recommendations.length > 0) {
    lines.push("### Start here");
    lines.push("");
    report.recommendations.slice(0, 3).forEach((r, i) => {
      const usd = monthlyUsdSavings(r, report.windowDays);
      lines.push(`${i + 1}. **${mdEscape(r.title)}**${usd >= 0.01 ? ` (~${formatUsd(usd)}/mo)` : ""}: ${mdEscape(r.suggestedAction)}`);
    });
    lines.push("");
  }

  if (showAll || section === "tokens") {
    lines.push("## 1. Token Attribution");
    lines.push("");
    lines.push("| Agent | Sessions | Turns | Total Tokens | Cache Hit | Est. Cost |");
    lines.push("|---|---:|---:|---:|---:|---:|");
    for (const a of ["claude", "codex", "antigravity"] as AgentId[]) {
      const b = report.tokenAttribution.byAgent[a];
      lines.push(
        `| ${a} | ${b.sessions} | ${b.turns} | ${formatTokens(b.usage.totalTokens)} | ${formatPercent(b.cacheHitRate)} | ${formatUsd(b.estimatedCostUsd)} |`
      );
    }
    lines.push("");

    lines.push("### Static Context Tax (Per-Turn Baseline)");
    lines.push("");
    lines.push("| Agent | Instructions | Skill Catalog | MCP Schemas | Total / Turn | Total Tax (Turns × Tax) |");
    lines.push("|---|---:|---:|---:|---:|---:|");
    for (const st of report.tokenAttribution.staticContextTax) {
      lines.push(
        `| ${st.agent} | ${formatTokens(st.instructionTokensPerTurn)} | ${formatTokens(st.skillCatalogTokensPerTurn)} | ${formatTokens(st.mcpSchemaTokensPerTurn)} | ${formatTokens(st.totalStaticTokensPerTurn)} | ${formatTokens(st.estimatedRawStaticTokens)} |`
      );
    }
    lines.push("");

    if (report.tokenAttribution.toolBloat.length > 0) {
      lines.push("### Top Noisy Tools (Output Bloat)");
      lines.push("");
      lines.push("| Tool | Calls | Error Rate | Est. Output Tokens | Avg / Call | Max |");
      lines.push("|---|---:|---:|---:|---:|---:|");
      for (const t of report.tokenAttribution.toolBloat.slice(0, 8)) {
        lines.push(
          `| \`${mdEscape(t.toolName)}\` | ${t.callCount} | ${formatPercent(t.errorRate)} | ${formatTokens(t.estimatedOutputTokens)} | ${formatTokens(t.avgOutputTokens)} | ${formatTokens(t.maxOutputTokens)} |`
        );
      }
      lines.push("");
    }

    if (report.tokenAttribution.expensiveSessions.length > 0) {
      lines.push("### Top Expensive Sessions");
      lines.push("");
      lines.push("| Agent | Model | Turns | Compactions | Tokens | Est. Cost | Title |");
      lines.push("|---|---|---:|---:|---:|---:|---|");
      for (const s of report.tokenAttribution.expensiveSessions.slice(0, 8)) {
        lines.push(
          `| ${s.agent} | ${mdEscape(s.primaryModel ?? "-")} | ${s.turnCount} | ${s.compactionCount} | ${formatTokens(s.totalTokens)} | ${formatUsd(s.estimatedCostUsd)} | ${mdEscape(s.title.slice(0, 48))} |`
        );
      }
      lines.push("");
    }
  }

  if (showAll || section === "mcp") {
    lines.push("## 2. MCP ROI Audit");
    lines.push("");
    if (report.mcpAudit.servers.length === 0) {
      lines.push("_No configured or observed MCP servers found._");
    } else {
      lines.push(
        `Summary: **${report.mcpAudit.zombieCount}** zombie, **${report.mcpAudit.lowRoiCount}** low-ROI, **${report.mcpAudit.noisyCount}** noisy, **${report.mcpAudit.idleCount ?? 0}** idle plugin(s) (schema size unknown). \`*\` = estimated schema size.`
      );
      lines.push("");
      lines.push("| Agent | Server | Grade | Source | Tools | Schema/Turn | Schema Tax | Calls | Avg Resp |");
      lines.push("|---|---|---|---|---:|---:|---:|---:|---:|");
      for (const m of report.mcpAudit.servers) {
        lines.push(
          `| ${m.agent} | \`${mdEscape(m.name)}\` | **${m.grade}** | ${m.grade === "idle" ? "n/a" : m.probeStatus} | ${m.toolCount} | ${m.grade === "idle" ? "?" : `${formatTokens(m.schemaTokensEstimate)}${m.schemaEstimated ? "*" : ""}`} | ${formatTokens(m.estimatedSchemaTaxTokens)} | ${m.callCount} | ${formatTokens(m.avgResponseTokens)} |`
        );
      }
    }
    lines.push("");
  }

  if (showAll || section === "skills") {
    lines.push("## 3. Skill Lifecycle Audit");
    lines.push("");
    lines.push(
      `Installed: **${report.skillAudit.totalInstalled}** | Active: **${report.skillAudit.activeCount}** | Low-use: **${report.skillAudit.lowUseCount}** | Unused: **${report.skillAudit.unusedCount}** | Bloated (>120 tok): **${report.skillAudit.bloatedCount}** | Duplicate Groups: **${report.skillAudit.duplicateGroups.length}**`
    );
    lines.push("");

    const unused = groupUnusedSkills(report.skillAudit.skills);
    if (unused.length > 0) {
      lines.push("### Unused Skills (0 triggers in window)");
      lines.push("");
      lines.push("| Skill | Copies | Catalog Tok | Body Tok | Lifetime Uses | Real Path |");
      lines.push("|---|---:|---:|---:|---:|---|");
      for (const s of unused.slice(0, 20)) {
        lines.push(
          `| \`${mdEscape(s.name)}\` | ${s.copies} | ${s.catalogTokens} | ${s.bodyTokens} | ${s.lifetimeTriggers} | ${s.paths.map((p) => `\`${mdEscape(p)}\``).join("<br>")} |`
        );
      }
      lines.push("");
    }

    if (report.skillAudit.duplicateGroups.length > 0) {
      lines.push("### Duplicate Skill Copies");
      lines.push("");
      for (const g of report.skillAudit.duplicateGroups) {
        lines.push(`- **${g.name}**: ${g.copies.map((c) => `\`${c.realPath}\``).join(" | ")}`);
      }
      lines.push("");
    }
  }

  if (showAll || section === "habits") {
    lines.push("## 4. Recurring Habits -> Candidate Skills");
    lines.push("");
    if (
      report.habitMining.promptClusters.length === 0 &&
      report.habitMining.commandPatterns.length === 0
    ) {
      lines.push("_Not enough recurring prompt or command clusters in this window._");
    } else {
      for (const h of report.habitMining.promptClusters) {
        lines.push(
          `### Candidate: \`${h.suggestedSkillName}\` (${h.occurrences}x across ${h.distinctSessions} sessions)`
        );
        lines.push(`- Agents: ${h.agents.join(", ")} | Top tools: ${h.topTools.join(", ") || "-"}`);
        lines.push(`- Samples: ${h.samplePrompts.map((p) => `"${p}"`).join(" ; ")}`);
        lines.push("");
        lines.push("```markdown");
        lines.push(h.draftSkillMd.trimEnd());
        lines.push("```");
        lines.push("");
      }

      if (report.habitMining.commandPatterns.length > 0) {
        lines.push("### Recurring Domain CLI Patterns");
        lines.push("");
        lines.push("| Command Prefix | Count | Sessions | Error Rate | Suggested Skill |");
        lines.push("|---|---:|---:|---:|---|");
        for (const c of report.habitMining.commandPatterns) {
          lines.push(
            `| \`${mdEscape(c.commandPrefix)}\` | ${c.count} | ${c.distinctSessions} | ${formatPercent(c.errorRate)} | \`${c.suggestedSkillName}\` |`
          );
        }
        lines.push("");
      }
    }
  }

  if (showAll || section === "models") {
    lines.push("## 5. Model Tiering & Offloading");
    lines.push("");
    lines.push(
      `Flagship sessions: **${report.modelRouting.flagshipSessionsCount}** | High/xhigh effort: **${report.modelRouting.xhighSessionsCount}** | Offload candidates: **${report.modelRouting.offloadCandidatesCount}** (${formatPercent(report.modelRouting.offloadableShare)}) | Est. savings: **${formatUsd(report.modelRouting.estimatedMonthlySavingsUsd)}/mo**`
    );
    lines.push("");
    if (report.modelRouting.byBucket.length > 0) {
      lines.push("| Bucket | Sessions | Tokens | Est. Window Savings |");
      lines.push("|---|---:|---:|---:|");
      for (const b of report.modelRouting.byBucket) {
        lines.push(
          `| ${b.bucket} | ${b.count} | ${formatTokens(b.totalTokens)} | ${formatUsd(b.estimatedSavingsUsd)} |`
        );
      }
      lines.push("");
    }
  }

  if (showAll) {
    lines.push("## 6. Prioritized Action Plan");
    lines.push("");
    for (const r of report.recommendations) {
      const usd = monthlyUsdSavings(r, report.windowDays);
      const sav = [
        usd >= 0.01 ? `~${formatUsd(usd)}/mo` : "",
        r.estimatedTokenSavings > 0 ? `~${formatTokens(r.estimatedTokenSavings)} tokens` : "",
      ].filter(Boolean).join(", ");
      lines.push(`- **[${r.priority}] (${r.category}) ${r.title}**${sav ? ` (${sav})` : ""}`);
      lines.push(`  - Impact: ${r.impactSummary}`);
      lines.push(`  - Action: ${r.suggestedAction}`);
      if (r.targetPaths.length > 0) {
        lines.push(`  - Targets: ${r.targetPaths.map((p) => `\`${p}\``).join(", ")}`);
      }
    }
    lines.push("");
  }

  if (showAll || report.warnings.length > 0) {
    lines.push("## Data Notes");
    lines.push("");
    for (const n of buildDataNotes(report)) lines.push(`- ${n}`);
    const { brokenSymlinks } = groupWarnings(report.warnings);
    if (brokenSymlinks.length > 0) {
      lines.push(`- ${brokenSymlinks.length} broken skill symlink(s) skipped:`);
      for (const p of brokenSymlinks) lines.push(`  - \`${p}\``);
    }
    lines.push("");
  }

  return lines.join("\n");
}
