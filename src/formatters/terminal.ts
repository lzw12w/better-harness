import type { AgentId, FullAuditReport, Recommendation } from "../types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/tokens.js";
import type { ReportSection } from "./markdown.js";
import {
  buildDataNotes,
  groupUnusedSkills,
  groupWarnings,
  monthlyUsdSavings,
} from "./shared.js";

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

function savingsLabel(r: Recommendation, windowDays: number): string {
  const parts: string[] = [];
  const usd = monthlyUsdSavings(r, windowDays);
  if (usd >= 0.01) parts.push(`~${formatUsd(usd)}/mo`);
  if (r.estimatedTokenSavings > 0) parts.push(`~${formatTokens(r.estimatedTokenSavings)} tokens`);
  return parts.join(" · ");
}

function targetsLabel(paths: string[]): string {
  if (paths.length === 0) return "";
  const shown = paths.slice(0, 2).join(", ");
  return paths.length > 2 ? `${shown} (+${paths.length - 2} more)` : shown;
}

export function formatTerminalReport(
  report: FullAuditReport,
  section: ReportSection = "audit",
  isTty = Boolean(process.stdout.isTTY)
): string {
  const c = makeAnsi(isTty);
  const lines: string[] = [];
  const showAll = section === "audit";
  const heading = (n: number, title: string, why: string) => {
    lines.push(c.cyan(c.bold(`${n}. ${title}`)));
    lines.push(c.dim(`   ${why}`));
  };

  lines.push("");
  lines.push(
    c.bold(
      `BETTER HARNESS AUDIT (${report.windowDays}d)  |  ${report.summary.totalSessions} sessions · ${report.summary.totalTurns} turns · ${formatTokens(report.summary.totalTokens)} tokens (~${formatUsd(report.summary.estimatedCostUsd)} est.)`
    )
  );
  lines.push(
    c.dim(
      `Cache Hit: ${formatPercent(report.summary.cacheHitRate)}  |  Est. Savings Opportunity: ${formatUsd(report.summary.estimatedMonthlySavingsUsd)}/mo`
    )
  );
  lines.push("");

  if (showAll && report.recommendations.length > 0) {
    lines.push(c.bold("START HERE"));
    report.recommendations.slice(0, 3).forEach((r, i) => {
      const sav = savingsLabel(r, report.windowDays);
      lines.push(`  ${i + 1}. ${r.title}${sav ? c.green(`  (${sav})`) : ""}`);
    });
    lines.push(c.dim("  Full checklist with file targets: section 6 below."));
    lines.push("");
  }

  if (showAll || section === "tokens") {
    heading(1, "TOKEN ATTRIBUTION", "Where tokens and money go, and how much is fixed overhead sent on every turn.");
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
    lines.push(c.bold("  Static Context Tax (sent on every turn before your prompt):"));
    for (const st of report.tokenAttribution.staticContextTax) {
      if (st.totalStaticTokensPerTurn === 0 && st.turns === 0) continue;
      lines.push(
        `    ${padRight(st.agent, 12)} ~${padLeft(formatTokens(st.totalStaticTokensPerTurn), 6)}/turn (rules ${formatTokens(st.instructionTokensPerTurn)} + skills ${formatTokens(st.skillCatalogTokensPerTurn)} + mcp ${formatTokens(st.mcpSchemaTokensPerTurn)}) × ${st.turns} turns`
      );
    }

    if (report.tokenAttribution.toolBloat.length > 0) {
      lines.push("");
      lines.push(c.bold("  Top Noisy Tools (output fed back into context):"));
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
          `    ${padRight(s.agent, 11)} ${padRight(s.primaryModel ?? "-", 18)} ${padLeft(formatTokens(s.totalTokens), 8)} (${padLeft(formatUsd(s.estimatedCostUsd), 7)}) ${padLeft(String(s.turnCount), 3)}t  ${s.title.replace(/\s+/g, " ").slice(0, 42)}`
        );
      }
    }
    lines.push("");
  }

  if (showAll || section === "mcp") {
    heading(2, "MCP ROI AUDIT", "Each MCP server's tool schemas are injected every turn; servers you rarely call cost more than they return.");
    const mcp = report.mcpAudit;
    if (mcp.servers.length === 0) {
      lines.push("  (No configured or invoked MCP servers detected)");
    } else {
      lines.push(
        `  Servers: ${mcp.servers.length} | Zombie: ${mcp.zombieCount} | Low-ROI: ${mcp.lowRoiCount} | Noisy: ${mcp.noisyCount} | Idle plugins: ${mcp.idleCount ?? 0}`
      );
      const flagged = mcp.servers.filter((m) => m.grade !== "healthy" && m.grade !== "idle");
      const listed = section === "mcp" ? mcp.servers : flagged.slice(0, 10);
      for (const m of listed) {
        const badge =
          m.grade === "zombie"
            ? c.red("[ZOMBIE ]")
            : m.grade === "low-roi"
              ? c.yellow("[LOW-ROI]")
              : m.grade === "noisy"
                ? c.magenta("[NOISY  ]")
                : m.grade === "idle"
                  ? c.dim("[IDLE   ]")
                  : c.green("[HEALTHY]");
        const srcTag =
          m.grade === "idle"
            ? c.dim("n/a   ")
            : m.probeStatus === "probed"
              ? c.green("probed")
              : m.probeStatus === "disk-cache"
                ? c.cyan("cache ")
                : m.probeStatus === "timeout"
                  ? c.yellow("t/o   ")
                  : m.probeStatus === "failed"
                    ? c.red("err   ")
                    : c.dim("est   ");
        const schema = m.grade === "idle" ? "     ?" : padLeft(formatTokens(m.schemaTokensEstimate), 6);
        lines.push(
          `  ${badge} ${padRight(`${m.agent}:${m.name}`, 28)} tools=${padLeft(String(m.toolCount), 2)} | schema=${schema}/t (${srcTag}) | calls=${padLeft(String(m.callCount), 4)} | avgResp=${padLeft(formatTokens(m.avgResponseTokens), 6)}`
        );
        if (m.heaviestTools && m.heaviestTools.length > 0 && section === "mcp") {
          lines.push(
            c.dim(
              `            heaviest: ${m.heaviestTools.slice(0, 3).map((t) => `${t.name}(${t.schemaTokens}t)`).join(", ")}`
            )
          );
        }
      }
      const hidden = mcp.servers.length - listed.length;
      if (hidden > 0) {
        lines.push(c.dim(`  … ${hidden} healthy/idle server(s) not shown (run \`bh mcp\` for all)`));
      }
    }
    lines.push("");
  }

  if (showAll || section === "skills") {
    heading(3, "SKILL LIFECYCLE", "Every installed skill's name + description sits in the catalog each turn, used or not.");
    const sa = report.skillAudit;
    lines.push(
      `  Installed: ${sa.totalInstalled} | Active: ${sa.activeCount} | Low-use: ${sa.lowUseCount} | Unused: ${sa.unusedCount} | Bloated (>120t): ${sa.bloatedCount} | Dupes: ${sa.duplicateGroups.length} | Broken links: ${sa.brokenSymlinks?.length ?? 0}`
    );
    lines.push(
      `  Unused Skill Catalog Tax: ~${sa.unusedCatalogTaxPerTurn} tok/turn (${formatTokens(sa.estimatedUnusedCatalogTokens)} across turns)`
    );
    const unused = groupUnusedSkills(sa.skills);
    if (unused.length > 0) {
      lines.push(c.bold("  Top Unused Skills:"));
      for (const s of unused.slice(0, 10)) {
        const life = s.lifetimeTriggers ? ` (lifetime: ${s.lifetimeTriggers})` : "";
        const copies = s.copies > 1 ? c.yellow(` ×${s.copies} copies`) : "";
        lines.push(
          `    - ${padRight(s.name, 26)} cat=${padLeft(String(s.catalogTokens), 3)}t body=${padLeft(formatTokens(s.bodyTokens), 5)}${life}${copies}`
        );
      }
      if (unused.length > 10) lines.push(c.dim(`    … ${unused.length - 10} more`));
    }
    if (sa.duplicateGroups.length > 0) {
      lines.push(
        c.yellow(
          `  Duplicate copies: ${sa.duplicateGroups.map((g) => g.name).join(", ")}`
        )
      );
    }
    lines.push("");
  }

  if (showAll || section === "habits") {
    heading(4, "HABITS -> SKILL CANDIDATES", "Prompts and commands you repeat across sessions; good candidates for a reusable skill.");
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
    heading(5, "MODEL TIERING & OFFLOADING", "Simple sessions run on flagship models or high effort could use a cheaper, faster tier.");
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
    heading(6, "ACTION PLAN (P0 -> P2)", "Ordered by priority, then by estimated savings.");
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
        const sav = savingsLabel(r, report.windowDays);
        lines.push(`  ${pBadge} ${c.bold(r.title)}${sav ? c.green(`  ${sav}`) : ""}`);
        lines.push(`       ${r.impactSummary}`);
        lines.push(`       ${c.cyan("->")} ${r.suggestedAction}`);
        const where = targetsLabel(r.targetPaths);
        if (where) lines.push(c.dim(`       where: ${where}`));
      }
    }
    lines.push("");
  }

  if (showAll) {
    const notes = buildDataNotes(report);
    const { brokenSymlinks } = groupWarnings(report.warnings);
    lines.push(c.bold("DATA NOTES"));
    for (const n of notes) lines.push(c.dim(`  - ${n}`));
    if (brokenSymlinks.length > 0) {
      lines.push(c.dim(`  - ${brokenSymlinks.length} broken skill symlink(s) skipped (listed in the action plan).`));
    }
    lines.push("");
  }

  return lines.join("\n");
}
