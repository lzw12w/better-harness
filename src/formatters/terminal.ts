import type { AgentId, FullAuditReport } from "../types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/tokens.js";
import type { ReportSection } from "./markdown.js";

function makeAnsi(useColor: boolean) {
  const wrap = (code: string, text: string) =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  return {
    bold: (t: string) => wrap("1", t),
    dim: (t: string) => wrap("2", t),
    cyan: (t: string) => wrap("36", t),
    green: (t: string) => wrap("32", t),
    yellow: (t: string) => wrap("33", t),
    red: (t: string) => wrap("31", t),
    magenta: (t: string) => wrap("35", t),
  };
}

function padRight(s: string, width: number): string {
  return s.length >= width ? s.slice(0, width) : s + " ".repeat(width - s.length);
}

function padLeft(s: string, width: number): string {
  return s.length >= width ? s.slice(0, width) : " ".repeat(width - s.length) + s;
}

function bar(ratio: number, width = 14): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export function formatTerminalReport(
  report: FullAuditReport,
  section: ReportSection = "audit",
  isTty = Boolean(process.stdout.isTTY)
): string {
  const c = makeAnsi(isTty);
  const lines: string[] = [];
  const showAll = section === "audit";

  lines.push("");
  lines.push(
    c.bold(
      `BETTER HARNESS AUDIT (${report.windowDays}d)  |  ${report.summary.totalSessions} sessions · ${report.summary.totalTurns} turns · ${formatTokens(report.summary.totalTokens)} tokens (~${formatUsd(report.summary.estimatedCostUsd)})`
    )
  );
  lines.push(
    c.dim(
      `Cache Hit: ${formatPercent(report.summary.cacheHitRate)}  |  Est. Monthly Savings Opportunity: ${formatUsd(report.summary.estimatedMonthlySavingsUsd)}/mo`
    )
  );
  lines.push("");

  if (showAll || section === "tokens") {
    lines.push(c.cyan(c.bold("1. TOKEN ATTRIBUTION")));
    const maxAgentTok = Math.max(
      1,
      ...(["claude", "codex", "antigravity"] as AgentId[]).map(
        (a) => report.tokenAttribution.byAgent[a].usage.totalTokens
      )
    );
    for (const a of ["claude", "codex", "antigravity"] as AgentId[]) {
      const b = report.tokenAttribution.byAgent[a];
      const share =
        report.summary.totalTokens > 0
          ? b.usage.totalTokens / report.summary.totalTokens
          : 0;
      lines.push(
        `  ${padRight(a, 12)} ${bar(b.usage.totalTokens / maxAgentTok)} ${padLeft(formatTokens(b.usage.totalTokens), 8)} (${padLeft(formatPercent(share), 5)}) | ${padLeft(String(b.sessions), 3)} sess · ${padLeft(String(b.turns), 4)} turns | cache ${padLeft(formatPercent(b.cacheHitRate), 5)} | ${padLeft(formatUsd(b.estimatedCostUsd), 7)}`
      );
    }

    lines.push("");
    lines.push(c.bold("  Static Context Tax (injected every turn):"));
    for (const st of report.tokenAttribution.staticContextTax) {
      if (st.totalStaticTokensPerTurn === 0 && st.turns === 0) continue;
      lines.push(
        `    ${padRight(st.agent, 12)} ~${padLeft(formatTokens(st.totalStaticTokensPerTurn), 6)}/turn (rules ${formatTokens(st.instructionTokensPerTurn)} + skills ${formatTokens(st.skillCatalogTokensPerTurn)} + mcp ${formatTokens(st.mcpSchemaTokensPerTurn)}) × ${st.turns} turns`
      );
    }

    if (report.tokenAttribution.toolBloat.length > 0) {
      lines.push("");
      lines.push(c.bold("  Top Noisy Tools (output bloat):"));
      for (const t of report.tokenAttribution.toolBloat.slice(0, 6)) {
        lines.push(
          `    ${padRight(t.toolName, 28)} ${padLeft(String(t.callCount), 5)} calls | err ${padLeft(formatPercent(t.errorRate), 5)} | out ${padLeft(formatTokens(t.estimatedOutputTokens), 7)} (avg ${formatTokens(t.avgOutputTokens)})`
        );
      }
    }

    if (report.tokenAttribution.expensiveSessions.length > 0) {
      lines.push("");
      lines.push(c.bold("  Most Expensive Sessions:"));
      for (const s of report.tokenAttribution.expensiveSessions.slice(0, 5)) {
        lines.push(
          `    ${padRight(s.agent, 11)} ${padRight(s.primaryModel ?? "-", 18)} ${padLeft(formatTokens(s.totalTokens), 8)} (${padLeft(formatUsd(s.estimatedCostUsd), 7)}) ${padLeft(String(s.turnCount), 3)}t  ${s.title.slice(0, 42)}`
        );
      }
    }
    lines.push("");
  }

  if (showAll || section === "mcp") {
    lines.push(c.cyan(c.bold("2. MCP ROI AUDIT")));
    if (report.mcpAudit.servers.length === 0) {
      lines.push("  (No configured or invoked MCP servers detected)");
    } else {
      lines.push(
        `  Servers: ${report.mcpAudit.servers.length} | Zombie: ${report.mcpAudit.zombieCount} | Low-ROI: ${report.mcpAudit.lowRoiCount} | Noisy: ${report.mcpAudit.noisyCount}`
      );
      for (const m of report.mcpAudit.servers.slice(0, 12)) {
        const badge =
          m.grade === "zombie"
            ? c.red("[ZOMBIE ]")
            : m.grade === "low-roi"
              ? c.yellow("[LOW-ROI]")
              : m.grade === "noisy"
                ? c.magenta("[NOISY  ]")
                : c.green("[HEALTHY]");
        const srcTag =
          m.probeStatus === "probed"
            ? c.green("probed")
            : m.probeStatus === "disk-cache"
              ? c.cyan("cache ")
              : m.probeStatus === "timeout"
                ? c.yellow("t/o   ")
                : m.probeStatus === "failed"
                  ? c.red("err   ")
                  : c.dim("est   ");
        lines.push(
          `  ${badge} ${padRight(`${m.agent}:${m.name}`, 28)} tools=${padLeft(String(m.toolCount), 2)} | schema=${padLeft(formatTokens(m.schemaTokensEstimate), 6)}/t (${srcTag}) | calls=${padLeft(String(m.callCount), 4)} | avgResp=${padLeft(formatTokens(m.avgResponseTokens), 6)}`
        );
        if (m.heaviestTools && m.heaviestTools.length > 0 && section === "mcp") {
          lines.push(
            c.dim(
              `            heaviest: ${m.heaviestTools.slice(0, 3).map((t) => `${t.name}(${t.schemaTokens}t)`).join(", ")}`
            )
          );
        }
      }
    }
    lines.push("");
  }

  if (showAll || section === "skills") {
    lines.push(c.cyan(c.bold("3. SKILL LIFECYCLE")));
    lines.push(
      `  Installed: ${report.skillAudit.totalInstalled} | Active: ${report.skillAudit.activeCount} | Low-use: ${report.skillAudit.lowUseCount} | Unused: ${report.skillAudit.unusedCount} | Bloated (>120t): ${report.skillAudit.bloatedCount} | Dupes: ${report.skillAudit.duplicateGroups.length}`
    );
    lines.push(
      `  Unused Skill Catalog Tax: ~${report.skillAudit.unusedCatalogTaxPerTurn} tok/turn (${formatTokens(report.skillAudit.estimatedUnusedCatalogTokens)} across turns)`
    );
    const unused = report.skillAudit.skills.filter((s) => s.status === "unused");
    if (unused.length > 0) {
      lines.push(c.bold("  Top Unused Skills:"));
      for (const s of unused.slice(0, 10)) {
        const life = s.lifetimeTriggers ? ` (lifetime: ${s.lifetimeTriggers})` : "";
        lines.push(
          `    - ${padRight(s.name, 26)} cat=${padLeft(String(s.catalogTokens), 3)}t body=${padLeft(formatTokens(s.bodyTokens), 5)}${life}`
        );
      }
    }
    if (report.skillAudit.duplicateGroups.length > 0) {
      lines.push(
        c.yellow(
          `  Duplicate copies: ${report.skillAudit.duplicateGroups.map((g) => g.name).join(", ")}`
        )
      );
    }
    lines.push("");
  }

  if (showAll || section === "habits") {
    lines.push(c.cyan(c.bold("4. HABITS -> SKILL CANDIDATES")));
    lines.push(`  Analyzed ${report.habitMining.analyzedPrompts} user prompts`);
    if (report.habitMining.promptClusters.length === 0) {
      lines.push("  (No recurring prompt clusters met threshold)");
    } else {
      for (const h of report.habitMining.promptClusters.slice(0, 5)) {
        lines.push(
          `  * ${c.bold(h.suggestedSkillName)} (${h.occurrences}x across ${h.distinctSessions} sessions, ${h.agents.join("/")})`
        );
        if (h.samplePrompts[0]) {
          lines.push(c.dim(`      e.g. "${h.samplePrompts[0].slice(0, 90)}"`));
        }
      }
    }
    if (report.habitMining.commandPatterns.length > 0) {
      lines.push(c.bold("  Top Domain CLI Workflows:"));
      for (const cp of report.habitMining.commandPatterns.slice(0, 5)) {
        lines.push(
          `    - ${padRight(cp.commandPrefix, 24)} ${padLeft(String(cp.count), 4)}x in ${cp.distinctSessions} sess (err ${formatPercent(cp.errorRate)})`
        );
      }
    }
    lines.push("");
  }

  if (showAll || section === "models") {
    lines.push(c.cyan(c.bold("5. MODEL TIERING & OFFLOADING")));
    lines.push(
      `  Flagship: ${report.modelRouting.flagshipSessionsCount}/${report.modelRouting.totalSessionsEvaluated} sessions | High/xhigh effort: ${report.modelRouting.xhighSessionsCount}`
    );
    lines.push(
      `  Offloadable to light/mid: ${report.modelRouting.offloadCandidatesCount} sessions (${formatPercent(report.modelRouting.offloadableShare)}) -> est. ${formatUsd(report.modelRouting.estimatedMonthlySavingsUsd)}/mo savings`
    );
    for (const b of report.modelRouting.byBucket) {
      lines.push(
        `    - ${padRight(b.bucket, 20)} ${padLeft(String(b.count), 3)} sess | ${padLeft(formatTokens(b.totalTokens), 8)} | save ~${formatUsd(b.estimatedSavingsUsd)}`
      );
    }
    lines.push("");
  }

  if (showAll) {
    lines.push(c.cyan(c.bold("6. ACTION PLAN (P0 -> P2)")));
    if (report.recommendations.length === 0) {
      lines.push("  Looks clean! No high-impact issues found.");
    } else {
      for (const r of report.recommendations) {
        const pBadge =
          r.priority === "P0"
            ? c.red(`[${r.priority}]`)
            : r.priority === "P1"
              ? c.yellow(`[${r.priority}]`)
              : c.dim(`[${r.priority}]`);
        lines.push(`  ${pBadge} ${c.bold(r.title)}`);
        lines.push(`       ${r.impactSummary}`);
        lines.push(c.dim(`       -> ${r.suggestedAction}`));
      }
    }
    lines.push("");
  }

  if (report.warnings.length > 0 && showAll) {
    lines.push(c.dim(`Warnings (${report.warnings.length}): ${report.warnings[0]}`));
    lines.push("");
  }

  return lines.join("\n");
}
