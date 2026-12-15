import type { FullAuditReport, InsightsNarrative } from "../types.js";
import { formatTokens, formatUsd } from "../utils/tokens.js";

function asObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function asStr(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function asArr<T = unknown>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function numRecord(v: unknown): Record<string, number> | undefined {
  const obj = asObj(v);
  if (!obj) return undefined;
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(obj)) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      out[k] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function normalizeInsightsNarrative(raw: unknown): InsightsNarrative {
  const root = asObj(raw);
  if (!root) return {};

  const out: InsightsNarrative = {};

  const header = asObj(root.header);
  if (header) {
    out.header = {
      title: asStr(header.title),
      date_range: asStr(header.date_range),
      commits: typeof header.commits === "number" ? header.commits : undefined,
      hours: typeof header.hours === "number" ? header.hours : undefined,
    };
  }

  const glance = asObj(root.at_a_glance);
  if (glance) {
    out.at_a_glance = {
      whats_working: asStr(glance.whats_working),
      whats_hindering: asStr(glance.whats_hindering),
      quick_wins: asStr(glance.quick_wins),
      ambitious_workflows: asStr(glance.ambitious_workflows),
    };
  }

  const projAreas = asObj(root.project_areas);
  if (projAreas) {
    const areas = asArr(projAreas.areas)
      .map((a) => asObj(a))
      .filter((a): a is Record<string, unknown> => Boolean(a && asStr(a.name)))
      .map((a) => ({
        name: asStr(a.name)!,
        session_count: typeof a.session_count === "number" ? a.session_count : 0,
        description: asStr(a.description) ?? "",
      }));
    if (areas.length > 0) out.project_areas = { areas };
  }

  const style = asObj(root.interaction_style);
  if (style) {
    out.interaction_style = {
      narrative: asStr(style.narrative),
      key_pattern: asStr(style.key_pattern),
    };
  }

  // Support both execution_dimensions and codex_native_dimensions
  const dims = asObj(root.execution_dimensions ?? root.codex_native_dimensions);
  if (dims) {
    const mapDim = (v: unknown) => {
      const d = asObj(v);
      if (!d) return undefined;
      const examples = asArr(d.examples).map((e) => String(e)).filter(Boolean);
      const summary = asStr(d.summary);
      if (!summary && examples.length === 0) return undefined;
      return { summary, examples };
    };
    out.execution_dimensions = {
      instruction_handling: mapDim(dims.instruction_handling),
      tool_execution: mapDim(dims.tool_execution),
      verification_quality: mapDim(dims.verification_quality),
      handoff_quality: mapDim(dims.handoff_quality),
    };
  }

  // Support execution_strengths and legacy what_works
  const strengths = asObj(root.execution_strengths ?? root.what_works);
  if (strengths) {
    const workflows = asArr(strengths.impressive_workflows)
      .map((w) => asObj(w))
      .filter((w): w is Record<string, unknown> => Boolean(w && asStr(w.title)))
      .map((w) => ({
        title: asStr(w.title)!,
        description: asStr(w.description) ?? "",
      }));
    if (asStr(strengths.intro) || workflows.length > 0) {
      out.execution_strengths = {
        intro: asStr(strengths.intro),
        impressive_workflows: workflows,
      };
    }
  }

  // Support reliability_risks and legacy friction_analysis
  const risks = asObj(root.reliability_risks ?? root.friction_analysis);
  if (risks) {
    const categories = asArr(risks.categories)
      .map((c) => asObj(c))
      .filter((c): c is Record<string, unknown> => Boolean(c && asStr(c.category)))
      .map((c) => ({
        category: asStr(c.category)!,
        description: asStr(c.description) ?? "",
        examples: asArr(c.examples).map((e) => String(e)).filter(Boolean),
      }));
    if (asStr(risks.intro) || categories.length > 0) {
      out.reliability_risks = {
        intro: asStr(risks.intro),
        categories,
      };
    }
  }

  const sugg = asObj(root.suggestions);
  if (sugg) {
    const guidance = asArr(
      sugg.guidance_file_additions ?? sugg.claude_md_additions
    )
      .map((g) => asObj(g))
      .filter((g): g is Record<string, unknown> => Boolean(g && asStr(g.addition)))
      .map((g) => ({
        target_file: asStr(g.target_file) ?? "AGENTS.md",
        addition: asStr(g.addition)!,
        why: asStr(g.why) ?? "",
      }));

    const capabilities = asArr(sugg.capabilities_to_try ?? sugg.features_to_try)
      .map((c) => asObj(c))
      .filter((c): c is Record<string, unknown> =>
        Boolean(c && (asStr(c.capability) ?? asStr(c.feature)))
      )
      .map((c) => ({
        capability: (asStr(c.capability) ?? asStr(c.feature))!,
        one_liner: asStr(c.one_liner) ?? "",
        why_for_you: asStr(c.why_for_you) ?? "",
        example: asStr(c.example) ?? asStr(c.example_code),
      }));

    const patterns = asArr(sugg.usage_patterns)
      .map((p) => asObj(p))
      .filter((p): p is Record<string, unknown> => Boolean(p && asStr(p.title)))
      .map((p) => ({
        title: asStr(p.title)!,
        suggestion: asStr(p.suggestion) ?? "",
        detail: asStr(p.detail) ?? "",
        copyable_prompt: asStr(p.copyable_prompt),
      }));

    out.suggestions = {
      guidance_file_additions: guidance,
      capabilities_to_try: capabilities,
      usage_patterns: patterns,
    };
  }

  const horizon = asObj(root.on_the_horizon);
  if (horizon) {
    const opportunities = asArr(horizon.opportunities)
      .map((o) => asObj(o))
      .filter((o): o is Record<string, unknown> => Boolean(o && asStr(o.title)))
      .map((o) => ({
        title: asStr(o.title)!,
        whats_possible: asStr(o.whats_possible) ?? "",
        how_to_try: asStr(o.how_to_try) ?? "",
        copyable_prompt: asStr(o.copyable_prompt),
      }));
    if (asStr(horizon.intro) || opportunities.length > 0) {
      out.on_the_horizon = {
        intro: asStr(horizon.intro),
        opportunities,
      };
    }
  }

  const fun = asObj(root.fun_ending);
  if (fun && (asStr(fun.headline) || asStr(fun.detail))) {
    out.fun_ending = {
      headline: asStr(fun.headline),
      detail: asStr(fun.detail),
    };
  }

  const stats = asObj(root.stats);
  if (stats) {
    out.stats = {
      tool_counts: numRecord(stats.tool_counts),
      language_counts: numRecord(stats.language_counts),
      goal_categories: numRecord(stats.goal_categories),
      friction_counts: numRecord(stats.friction_counts),
    };
  }

  return out;
}

export function buildDeterministicInsights(
  report: FullAuditReport
): InsightsNarrative {
  const days = report.tokenAttribution.byDay;
  const dateRange =
    days.length > 0
      ? `${days[0].date} to ${days[days.length - 1].date}`
      : undefined;

  const activeSkills = [
    ...new Set(report.skillAudit.skills.filter((s) => s.status === "active").map((s) => s.name)),
  ].slice(0, 3);

  const topZombie = report.mcpAudit.servers.find((s) => s.grade === "zombie");
  const topLowRoi = report.mcpAudit.servers.find((s) => s.grade === "low-roi");
  const topTool = report.tokenAttribution.toolBloat[0];

  const whatsWorking = [
    `Across ${report.summary.totalSessions} sessions (${report.summary.totalTurns} turns), prompt caching achieved ${report.summary.cacheHitRate !== null ? (report.summary.cacheHitRate * 100).toFixed(1) + "%" : "N/A"} hit rate.`,
    activeSkills.length > 0
      ? `Core skills (${activeSkills.join(", ")}) are actively reused in real workflows.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  const hinderingParts: string[] = [];
  if (report.mcpAudit.zombieCount + report.mcpAudit.lowRoiCount > 0) {
    const sampleName = topLowRoi?.name ?? topZombie?.name ?? "unused MCPs";
    hinderingParts.push(
      `${report.mcpAudit.zombieCount} zombie and ${report.mcpAudit.lowRoiCount} low-ROI MCP servers (e.g. ${sampleName}) inject static schemas every turn.`
    );
  }
  if (report.skillAudit.unusedCount > 0) {
    hinderingParts.push(
      `${report.skillAudit.unusedCount} installed skills had 0 triggers (~${report.skillAudit.unusedCatalogTaxPerTurn} catalog tokens/turn).`
    );
  }
  if (report.tokenAttribution.compactedSessionsCount > 0) {
    hinderingParts.push(
      `${report.tokenAttribution.compactedSessionsCount} sessions hit context compaction.`
    );
  }

  const quickWins = [
    report.modelRouting.offloadCandidatesCount > 0
      ? `Route ${report.modelRouting.offloadCandidatesCount} simple flagship sessions to light/mid models (~${formatUsd(report.modelRouting.estimatedMonthlySavingsUsd)}/mo).`
      : "",
    report.mcpAudit.zombieCount > 0
      ? `Disable ${report.mcpAudit.zombieCount} zero-call MCP server(s).`
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  const topHabit = report.habitMining.promptClusters[0];
  const ambitiousWorkflows = topHabit
    ? `Codify "${topHabit.suggestedSkillName}" (repeated ${topHabit.occurrences}x across ${topHabit.distinctSessions} sessions) and automate recurring multi-step workflows as lightweight skills.`
    : "Standardize recurring repository checks into compact skills with <80-token descriptions.";

  const guidanceAdditions: Array<{
    target_file: string;
    addition: string;
    why: string;
  }> = [];

  if (topTool && topTool.estimatedOutputTokens > 50_000) {
    guidanceAdditions.push({
      target_file: "AGENTS.md / CLAUDE.md",
      addition:
        "## Output & File Reading Discipline\n- Always pass line ranges (`StartLine`/`EndLine` or `offset`/`limit`) when reading files > 200 lines.\n- Pipe verbose test/build commands through `tail -n 80` or quiet flags before printing.",
      why: `${topTool.toolName} emitted ~${formatTokens(topTool.estimatedOutputTokens)} tokens across ${topTool.callCount} calls (avg ${formatTokens(topTool.avgOutputTokens)}/call).`,
    });
  }

  if (report.modelRouting.xhighSessionsCount >= 3) {
    guidanceAdditions.push({
      target_file: "Codex config / Subagent defaults",
      addition:
        "## Model & Effort Routing\n- Default to `medium` reasoning effort and light/mid models for read-only Q&A, quick ops, and doc summaries.\n- Escalate to flagship / `high` only for multi-file refactors or root-cause debugging.",
      why: `${report.modelRouting.xhighSessionsCount} sessions ran with high/xhigh effort and ${report.modelRouting.offloadCandidatesCount} flagship sessions scored <= 30 complexity.`,
    });
  }

  const toolCounts: Record<string, number> = {};
  for (const t of report.tokenAttribution.toolBloat.slice(0, 12)) {
    toolCounts[t.toolName] = t.callCount;
  }

  return {
    header: {
      title: "Better Harness & Usage Insights",
      date_range: dateRange,
    },
    at_a_glance: {
      whats_working: whatsWorking,
      whats_hindering:
        hinderingParts.join(" ") || "No major context bottlenecks detected.",
      quick_wins:
        quickWins || "Review the prioritized P0/P1 checklist below.",
      ambitious_workflows: ambitiousWorkflows,
    },
    project_areas: {
      areas: report.tokenAttribution.byProject.slice(0, 6).map((p) => ({
        name: p.projectPath,
        session_count: p.sessions,
        description: `${p.turns} turns consuming ${formatTokens(p.totalTokens)} tokens (~${formatUsd(p.estimatedCostUsd)}).`,
      })),
    },
    suggestions: {
      guidance_file_additions: guidanceAdditions,
    },
    stats: {
      tool_counts: toolCounts,
      language_counts: report.languageCounts,
    },
  };
}
