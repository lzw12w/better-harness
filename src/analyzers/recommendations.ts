import type {
  HabitMiningReport,
  McpAuditReport,
  ModelRoutingReport,
  Recommendation,
  SkillAuditReport,
  TokenAttributionReport,
} from "../types.js";
import { formatTokens, formatUsd } from "../utils/tokens.js";

export function buildRecommendations(inputs: {
  tokenAttribution: TokenAttributionReport;
  mcpAudit: McpAuditReport;
  skillAudit: SkillAuditReport;
  habitMining: HabitMiningReport;
  modelRouting: ModelRoutingReport;
}): Recommendation[] {
  const recs: Recommendation[] = [];
  const { tokenAttribution, mcpAudit, skillAudit, habitMining, modelRouting } = inputs;

  // 1. Zombie & Low-ROI MCPs
  const zombies = mcpAudit.servers.filter((s) => s.grade === "zombie");
  if (zombies.length > 0) {
    const topZombies = zombies.slice(0, 4);
    const wasteTokens = zombies.reduce((a, s) => a + s.estimatedWasteTokens, 0);
    const wasteUsd = zombies.reduce((a, s) => a + s.estimatedWasteUsd, 0);
    // A P0 should rest on measured schema sizes, not the per-server fallback guess.
    const anyMeasured = zombies.some((z) => !z.schemaEstimated);
    recs.push({
      id: "mcp-zombies",
      priority: wasteTokens > 100_000 && anyMeasured ? "P0" : "P1",
      category: "mcp",
      title: `Disable ${zombies.length} unused (zombie) MCP server(s)`,
      impactSummary: `0 calls in window while injecting schema across turns (~${formatTokens(wasteTokens)} wasted context tokens)`,
      estimatedTokenSavings: wasteTokens,
      estimatedUsdSavings: wasteUsd,
      targetPaths: [
        ...new Set(topZombies.map((z) => z.configPath).filter(Boolean) as string[]),
      ],
      actionType: "disable-mcp",
      suggestedAction: `Disable or move to project-only scope: ${topZombies.map((z) => `${z.agent}:${z.name}`).join(", ")}${zombies.length > topZombies.length ? ` (+${zombies.length - topZombies.length} more)` : ""}`,
    });
  }

  const noisyOrLowRoi = mcpAudit.servers.filter(
    (s) => s.grade === "low-roi" || s.grade === "noisy"
  );
  for (const s of noisyOrLowRoi.slice(0, 3)) {
    recs.push({
      id: `mcp-${s.grade}-${s.agent}-${s.name}`,
      priority: s.estimatedWasteTokens > 200_000 && !s.schemaEstimated ? "P0" : "P1",
      category: "mcp",
      title:
        s.grade === "noisy"
          ? `Trim verbose responses from MCP ${s.agent}:${s.name}`
          : `Scope down low-ROI MCP ${s.agent}:${s.name}`,
      impactSummary:
        s.grade === "noisy"
          ? `${s.callCount} calls averaging ${formatTokens(s.avgResponseTokens)} tokens/response`
          : `${s.callCount} calls vs ~${formatTokens(s.estimatedSchemaTaxTokens)} schema tax tokens${s.schemaEstimated ? " (schema size estimated; run with --probe-mcp to measure)" : ""}`,
      estimatedTokenSavings: s.estimatedWasteTokens,
      estimatedUsdSavings: s.estimatedWasteUsd,
      targetPaths: s.configPath ? [s.configPath] : [],
      actionType: s.grade === "noisy" ? "trim-mcp-output" : "scope-mcp",
      suggestedAction:
        s.grade === "noisy"
          ? `Prefer targeted parameters / CLI alternatives instead of dumping full payloads from ${s.name}.`
          : `Enable ${s.name} only in workspaces that actively use it.`,
    });
  }

  const idlePlugins = mcpAudit.servers.filter((s) => s.grade === "idle");
  if (idlePlugins.length > 0) {
    recs.push({
      id: "mcp-idle-plugins",
      priority: "P2",
      category: "mcp",
      title: `Review ${idlePlugins.length} plugin(s) with no tool calls in this window`,
      impactSummary:
        "Their tool schemas are not stored on disk, so the per-turn cost cannot be measured; disabling unused ones removes whatever they inject.",
      estimatedTokenSavings: 0,
      estimatedUsdSavings: 0,
      targetPaths: [
        ...new Set(idlePlugins.map((p) => p.configPath).filter(Boolean) as string[]),
      ],
      actionType: "disable-plugin",
      suggestedAction: `Set enabled = false for plugins you do not use: ${idlePlugins.map((p) => `${p.agent}:${p.name}`).join(", ")}`,
    });
  }

  const brokenLinks = skillAudit.brokenSymlinks ?? [];
  if (brokenLinks.length > 0) {
    recs.push({
      id: "skills-broken-symlinks",
      priority: "P2",
      category: "skill",
      title: `Remove ${brokenLinks.length} broken skill symlink(s)`,
      impactSummary:
        "These links point at skills that no longer exist; agents skip them, but they hide which skills are really installed.",
      estimatedTokenSavings: 0,
      estimatedUsdSavings: 0,
      targetPaths: brokenLinks,
      actionType: "remove-broken-symlinks",
      suggestedAction: `Delete the dangling links (e.g. rm ${brokenLinks.slice(0, 2).map((p) => JSON.stringify(p)).join(" ")}${brokenLinks.length > 2 ? " …" : ""}).`,
    });
  }

  // 2. Model Offloading & Effort Tuning
  if (modelRouting.offloadCandidatesCount > 0) {
    const totalOffloadTokens = modelRouting.byBucket.reduce(
      (a, b) => a + b.totalTokens,
      0
    );
    recs.push({
      id: "model-offload-light",
      priority: modelRouting.estimatedMonthlySavingsUsd >= 5 ? "P0" : "P1",
      category: "model",
      title: `Offload ${modelRouting.offloadCandidatesCount} simple flagship session(s) to light/mid models`,
      impactSummary: `${Math.round(modelRouting.offloadableShare * 100)}% of flagship sessions scored <= 30 complexity (~${formatUsd(modelRouting.estimatedMonthlySavingsUsd)}/mo potential savings)`,
      estimatedTokenSavings: 0,
      estimatedUsdSavings: modelRouting.estimatedMonthlySavingsUsd,
      targetPaths: [],
      actionType: "route-model-tier",
      suggestedAction:
        "Use Haiku / Flash / Mini (or non-xhigh effort) for read-only Q&A, quick ops, summaries, and single-file tweaks.",
    });
    void totalOffloadTokens;
  }

  if (modelRouting.xhighSessionsCount >= 5) {
    recs.push({
      id: "model-xhigh-effort",
      priority: "P1",
      category: "model",
      title: `Lower default reasoning effort from xhigh/high on ${modelRouting.xhighSessionsCount} session(s)`,
      impactSummary: "High reasoning effort multiplies latency and output token spend even on routine tasks.",
      estimatedTokenSavings: 0,
      estimatedUsdSavings: 0,
      targetPaths: [],
      actionType: "tune-reasoning-effort",
      suggestedAction: "Default to medium effort and escalate to high/xhigh only for deep debugging or architecture.",
    });
  }

  // 3. Unused / Bloated / Duplicate Skills
  if (skillAudit.unusedCount > 0) {
    recs.push({
      id: "skills-unused",
      priority: skillAudit.estimatedUnusedCatalogTokens > 100_000 ? "P0" : "P1",
      category: "skill",
      title: `Archive or prune ${skillAudit.unusedCount} unused skill(s)`,
      impactSummary: `~${skillAudit.unusedCatalogTaxPerTurn} catalog tokens/turn injected (${formatTokens(skillAudit.estimatedUnusedCatalogTokens)} total across turns)`,
      estimatedTokenSavings: skillAudit.estimatedUnusedCatalogTokens,
      estimatedUsdSavings: (skillAudit.estimatedUnusedCatalogTokens / 1_000_000) * 0.6,
      targetPaths: skillAudit.skills
        .filter((s) => s.status === "unused")
        .slice(0, 5)
        .map((s) => s.realPath),
      actionType: "archive-skills",
      suggestedAction:
        "Move unused skills to an archive folder or remove symlinks from agent skill directories.",
    });
  }

  if (skillAudit.bloatedCount > 0) {
    const bloated = skillAudit.skills.filter((s) => s.bloatedDescription);
    recs.push({
      id: "skills-bloated-desc",
      priority: "P1",
      category: "skill",
      title: `Tighten ${skillAudit.bloatedCount} bloated SKILL.md description(s) (>120 tokens)`,
      impactSummary: `Descriptions stay in context on every turn; keep triggers crisp (<80 tokens).`,
      estimatedTokenSavings: bloated.reduce(
        (a, s) => a + Math.max(0, s.catalogTokens - 80) * 50,
        0
      ),
      estimatedUsdSavings: 0,
      targetPaths: bloated.slice(0, 5).map((s) => `${s.realPath}/SKILL.md`),
      actionType: "trim-skill-description",
      suggestedAction: `Condense frontmatter descriptions in: ${bloated.slice(0, 4).map((s) => s.name).join(", ")}`,
    });
  }

  if (skillAudit.duplicateGroups.length > 0) {
    recs.push({
      id: "skills-duplicates",
      priority: "P2",
      category: "skill",
      title: `Deduplicate ${skillAudit.duplicateGroups.length} skill(s) copied across directories`,
      impactSummary: "Replace duplicate copies with symlinks to ~/.agents/skills to avoid drift and double injection.",
      estimatedTokenSavings: 0,
      estimatedUsdSavings: 0,
      targetPaths: skillAudit.duplicateGroups
        .slice(0, 5)
        .flatMap((g) => g.copies.map((c) => c.realPath)),
      actionType: "dedupe-skills",
      suggestedAction: `Consolidate: ${skillAudit.duplicateGroups.map((g) => g.name).join(", ")}`,
    });
  }

  // 4. Habits to codify into Skills
  if (habitMining.promptClusters.length > 0) {
    const topHabit = habitMining.promptClusters[0];
    recs.push({
      id: "habit-codify-skill",
      priority: "P1",
      category: "habit",
      title: `Codify ${habitMining.promptClusters.length} recurring prompt habit(s) into Skills`,
      impactSummary: `Top habit "${topHabit.suggestedSkillName}" repeated ${topHabit.occurrences}x across ${topHabit.distinctSessions} sessions.`,
      estimatedTokenSavings: Math.round(topHabit.totalSessionTokens * 0.1),
      estimatedUsdSavings: 0,
      targetPaths: [],
      actionType: "create-skill-from-habit",
      suggestedAction:
        "Review generated SKILL.md drafts (`bh habits --export-drafts`) and install the high-value ones.",
    });
  }

  // 5. Dynamic context & session hygiene
  const topNoisyTool = tokenAttribution.toolBloat[0];
  if (topNoisyTool && topNoisyTool.estimatedOutputTokens > 100_000) {
    recs.push({
      id: "context-tool-bloat",
      priority: "P0",
      category: "context",
      title: `Reduce noisy output from tool "${topNoisyTool.toolName}"`,
      impactSummary: `${topNoisyTool.callCount} calls emitted ~${formatTokens(topNoisyTool.estimatedOutputTokens)} tokens (${Math.round(topNoisyTool.errorRate * 100)}% error rate)`,
      estimatedTokenSavings: Math.round(topNoisyTool.estimatedOutputTokens * 0.35),
      estimatedUsdSavings:
        ((topNoisyTool.estimatedOutputTokens * 0.35) / 1_000_000) * 0.6,
      targetPaths: [],
      actionType: "filter-command-output",
      suggestedAction:
        "Add quiet flags, head/tail limits, or targeted line ranges (StartLine/EndLine) in AGENTS.md/CLAUDE.md rules.",
    });
  }

  if (tokenAttribution.compactedSessionsCount >= 3 || tokenAttribution.longSessionsCount >= 5) {
    recs.push({
      id: "context-session-hygiene",
      priority: "P2",
      category: "context",
      title: "Start fresh sessions earlier to avoid context snowballing",
      impactSummary: `${tokenAttribution.compactedSessionsCount} compacted session(s) and ${tokenAttribution.longSessionsCount} long session(s) (>=30 turns)`,
      estimatedTokenSavings: 0,
      estimatedUsdSavings: 0,
      targetPaths: [],
      actionType: "session-hygiene",
      suggestedAction:
        "Hand off to a fresh session after finishing each self-contained subtask instead of carrying 100K+ history.",
    });
  }

  const pRank = (p: Recommendation["priority"]) => (p === "P0" ? 0 : p === "P1" ? 1 : 2);
  return recs.sort((a, b) => {
    const pd = pRank(a.priority) - pRank(b.priority);
    if (pd !== 0) return pd;
    return b.estimatedUsdSavings - a.estimatedUsdSavings || b.estimatedTokenSavings - a.estimatedTokenSavings;
  });
}
