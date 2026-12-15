import type {
  FullAuditReport,
  Recommendation,
  SkillAuditEntry,
} from "../types.js";

export interface UnusedSkillGroup {
  name: string;
  copies: number;
  /** Summed across copies: every mounted copy is listed in some agent's catalog. */
  catalogTokens: number;
  bodyTokens: number;
  lifetimeTriggers: number;
  paths: string[];
}

export function groupUnusedSkills(skills: SkillAuditEntry[]): UnusedSkillGroup[] {
  const groups = new Map<string, UnusedSkillGroup>();
  for (const s of skills) {
    if (s.status !== "unused") continue;
    const key = s.name.trim().toLowerCase();
    let g = groups.get(key);
    if (!g) {
      g = { name: s.name, copies: 0, catalogTokens: 0, bodyTokens: 0, lifetimeTriggers: 0, paths: [] };
      groups.set(key, g);
    }
    g.copies++;
    g.catalogTokens += s.catalogTokens;
    g.bodyTokens = Math.max(g.bodyTokens, s.bodyTokens);
    g.lifetimeTriggers = Math.max(g.lifetimeTriggers, s.lifetimeTriggers ?? 0);
    g.paths.push(s.realPath);
  }
  return [...groups.values()].sort((a, b) => b.catalogTokens - a.catalogTokens);
}

/**
 * Model-routing savings are already monthly; the other analyzers report savings for the
 * audit window, so scale those to a month to keep every action comparable.
 */
export function monthlyUsdSavings(r: Recommendation, windowDays: number): number {
  if (r.category === "model") return r.estimatedUsdSavings;
  return windowDays > 0 ? (r.estimatedUsdSavings * 30) / windowDays : r.estimatedUsdSavings;
}

export interface GroupedWarnings {
  brokenSymlinks: string[];
  other: string[];
}

export function groupWarnings(warnings: string[]): GroupedWarnings {
  const brokenSymlinks: string[] = [];
  const other: string[] = [];
  for (const w of warnings) {
    if (w.startsWith("Broken skill symlink: ")) {
      brokenSymlinks.push(w.slice("Broken skill symlink: ".length));
    } else {
      other.push(w);
    }
  }
  return { brokenSymlinks, other };
}

/** Plain-language caveats about which numbers in the report are estimates. */
export function buildDataNotes(report: FullAuditReport): string[] {
  const notes: string[] = [];
  const { other } = groupWarnings(report.warnings);
  notes.push(...other);

  const estimatedSchemas = report.mcpAudit.servers.filter(
    (s) => s.schemaEstimated && s.grade !== "idle"
  ).length;
  if (estimatedSchemas > 0) {
    notes.push(
      `${estimatedSchemas} MCP server schema size(s) are estimated (about 350 tokens per tool, or 2K per server when the tool count is unknown). Run \`bh mcp --probe-mcp\` to measure them.`
    );
  }
  notes.push(
    "Costs use public list prices per model family (unknown models are priced by tier), so treat dollar figures as relative, not as a bill."
  );
  return notes;
}
