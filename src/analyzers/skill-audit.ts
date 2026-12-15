import path from "node:path";
import type { CollectedHarnessData } from "../adapters/index.js";
import type {
  AgentId,
  DuplicateSkillGroup,
  InstalledSkill,
  SkillAuditEntry,
  SkillAuditReport,
  SkillStatus,
} from "../types.js";

function normalizeSkillKey(s: string): string {
  return s.trim().toLowerCase().replace(/[_\s]+/g, "-");
}

function turnsForSkill(
  skill: InstalledSkill,
  turnsByAgent: Record<AgentId, number>
): number {
  const agents = new Set<AgentId>();
  for (const m of skill.mountPaths) {
    if (m.agent === "shared") {
      agents.add("claude");
      agents.add("codex");
    } else {
      agents.add(m.agent);
    }
  }
  let sum = 0;
  for (const a of agents) sum += turnsByAgent[a] ?? 0;
  return sum;
}

export function analyzeSkillAudit(data: CollectedHarnessData): SkillAuditReport {
  const turnsByAgent: Record<AgentId, number> = {
    claude: data.adapters.claude.sessions.reduce((a, s) => a + s.turnCount, 0),
    codex: data.adapters.codex.sessions.reduce((a, s) => a + s.turnCount, 0),
    antigravity: data.adapters.antigravity.sessions.reduce(
      (a, s) => a + s.turnCount,
      0
    ),
  };

  // Count window triggers across all sessions
  const triggerCounts = new Map<string, number>();
  const lastTriggerAt = new Map<string, number>();

  for (const agent of ["claude", "codex", "antigravity"] as AgentId[]) {
    for (const s of data.adapters[agent].sessions) {
      for (const rawName of s.triggeredSkills) {
        const key = normalizeSkillKey(rawName);
        triggerCounts.set(key, (triggerCounts.get(key) ?? 0) + 1);
        const prev = lastTriggerAt.get(key) ?? 0;
        if (s.updatedAt > prev) lastTriggerAt.set(key, s.updatedAt);
      }
    }
  }

  // Merge extra lifetime usage (e.g. ~/.claude.json skillUsage)
  const lifetimeUsage = new Map<string, { count: number; lastUsedAt?: number }>();
  for (const agent of ["claude", "codex", "antigravity"] as AgentId[]) {
    for (const [k, v] of Object.entries(data.adapters[agent].extraSkillUsage)) {
      const nk = normalizeSkillKey(k);
      const prev = lifetimeUsage.get(nk);
      lifetimeUsage.set(nk, {
        count: (prev?.count ?? 0) + v.count,
        lastUsedAt: Math.max(prev?.lastUsedAt ?? 0, v.lastUsedAt ?? 0) || undefined,
      });
    }
  }

  const byNameGroups = new Map<string, InstalledSkill[]>();
  const skills: SkillAuditEntry[] = [];

  let activeCount = 0;
  let lowUseCount = 0;
  let unusedCount = 0;
  let bloatedCount = 0;
  let unusedCatalogTaxPerTurn = 0;
  let estimatedUnusedCatalogTokens = 0;

  for (const sk of data.skills) {
    const candidateKeys = new Set<string>([
      normalizeSkillKey(sk.name),
      normalizeSkillKey(path.basename(sk.realPath)),
      ...sk.mountPaths.map((m) => normalizeSkillKey(path.basename(m.path))),
    ]);

    let windowTriggers = 0;
    let lastTs = 0;
    let lifeCount: number | undefined;
    let lifeLast: number | undefined;

    for (const k of candidateKeys) {
      windowTriggers = Math.max(windowTriggers, triggerCounts.get(k) ?? 0);
      lastTs = Math.max(lastTs, lastTriggerAt.get(k) ?? 0);
      const lu = lifetimeUsage.get(k);
      if (lu) {
        lifeCount = Math.max(lifeCount ?? 0, lu.count);
        if (lu.lastUsedAt) lifeLast = Math.max(lifeLast ?? 0, lu.lastUsedAt);
      }
    }

    let status: SkillStatus;
    if (windowTriggers >= 3) {
      status = "active";
      activeCount++;
    } else if (windowTriggers >= 1) {
      status = "low-use";
      lowUseCount++;
    } else {
      status = "unused";
      unusedCount++;
    }

    const bloatedDescription = sk.catalogTokens > 120;
    if (bloatedDescription) bloatedCount++;

    const exposedTurns = turnsForSkill(sk, turnsByAgent);
    const estimatedCatalogTaxTokens = sk.catalogTokens * exposedTurns;

    if (status === "unused") {
      unusedCatalogTaxPerTurn += sk.catalogTokens;
      estimatedUnusedCatalogTokens += estimatedCatalogTaxTokens;
    }

    const groupKey = normalizeSkillKey(sk.name);
    const list = byNameGroups.get(groupKey) ?? [];
    list.push(sk);
    byNameGroups.set(groupKey, list);

    skills.push({
      id: sk.id,
      name: sk.name,
      description: sk.description,
      realPath: sk.realPath,
      mountPaths: sk.mountPaths,
      catalogTokens: sk.catalogTokens,
      bodyTokens: sk.bodyTokens,
      windowTriggers,
      lifetimeTriggers: lifeCount,
      lastUsedAt: Math.max(lastTs, lifeLast ?? 0) || undefined,
      status,
      bloatedDescription,
      estimatedCatalogTaxTokens,
    });
  }

  const duplicateGroups: DuplicateSkillGroup[] = [];
  for (const [name, list] of byNameGroups.entries()) {
    if (list.length >= 2) {
      duplicateGroups.push({
        name,
        copies: list.map((s) => ({
          realPath: s.realPath,
          mountPaths: s.mountPaths,
          catalogTokens: s.catalogTokens,
        })),
      });
    }
  }

  skills.sort((a, b) => {
    const rank = (s: SkillStatus) => (s === "unused" ? 0 : s === "low-use" ? 1 : 2);
    const d = rank(a.status) - rank(b.status);
    if (d !== 0) return d;
    return b.estimatedCatalogTaxTokens - a.estimatedCatalogTaxTokens;
  });

  return {
    totalInstalled: skills.length,
    activeCount,
    lowUseCount,
    unusedCount,
    bloatedCount,
    duplicateGroups,
    unusedCatalogTaxPerTurn,
    estimatedUnusedCatalogTokens,
    brokenSymlinks: data.brokenSkillLinks ?? [],
    skills,
  };
}
