import assert from "node:assert/strict";
import test from "node:test";
import type { CollectedHarnessData } from "../src/adapters/index.js";
import { analyzeHabits } from "../src/analyzers/habit-miner.js";
import { analyzeMcpAudit } from "../src/analyzers/mcp-audit.js";
import { analyzeModelRouting } from "../src/analyzers/model-routing.js";
import { buildRecommendations } from "../src/analyzers/recommendations.js";
import { analyzeSkillAudit } from "../src/analyzers/skill-audit.js";
import { analyzeTokenAttribution } from "../src/analyzers/token-attribution.js";
import type { SessionRecord } from "../src/types.js";
import { emptyUsage } from "../src/utils/tokens.js";

function makeSession(partial: Partial<SessionRecord>): SessionRecord {
  const usage = partial.usage ?? {
    ...emptyUsage(),
    inputTokens: 1000,
    cacheReadTokens: 8000,
    outputTokens: 500,
    totalTokens: 9500,
  };
  return {
    id: partial.id ?? "s-1",
    agent: partial.agent ?? "claude",
    projectPath: partial.projectPath ?? "/tmp/proj",
    title: partial.title ?? "Test session",
    startedAt: partial.startedAt ?? Date.now() - 1000,
    updatedAt: partial.updatedAt ?? Date.now(),
    primaryModel: partial.primaryModel ?? "claude-opus-4-6",
    effort: partial.effort,
    usage,
    turnCount: partial.turnCount ?? 2,
    compactionCount: partial.compactionCount ?? 0,
    turns: partial.turns ?? [],
    userPrompts: partial.userPrompts ?? [],
    toolCalls: partial.toolCalls ?? [],
    triggeredSkills: partial.triggeredSkills ?? [],
    source: partial.source ?? "jsonl",
    hasCacheTelemetry: partial.hasCacheTelemetry ?? true,
  };
}

function makeFixtureData(): CollectedHarnessData {
  const now = Date.now();
  const s1 = makeSession({
    id: "s1",
    agent: "claude",
    primaryModel: "claude-opus-4-6",
    turnCount: 2,
    userPrompts: [
      {
        timestamp: now,
        text: "请帮我检查今天的 PR diff 并输出 code review 意见",
        charCount: 32,
        sessionId: "s1",
        agent: "claude",
      },
    ],
    toolCalls: [
      { name: "Bash", commandPrefix: "git diff", outputChars: 1200, isError: false },
      { name: "mcp__noisy_srv__dump", mcpServer: "noisy_srv", mcpTool: "dump", outputChars: 40000, isError: false },
    ],
    triggeredSkills: ["used-skill"],
  });

  const s2 = makeSession({
    id: "s2",
    agent: "claude",
    primaryModel: "claude-opus-4-6",
    turnCount: 2,
    userPrompts: [
      {
        timestamp: now,
        text: "请帮我检查这个分支的 PR diff 并输出 code review 意见",
        charCount: 34,
        sessionId: "s2",
        agent: "claude",
      },
      { timestamp: now, text: "继续", charCount: 2, sessionId: "s2", agent: "claude" },
    ],
    toolCalls: [{ name: "Bash", commandPrefix: "git diff", outputChars: 800, isError: false }],
    triggeredSkills: ["used-skill"],
  });

  const s3 = makeSession({
    id: "s3",
    agent: "codex",
    primaryModel: "gpt-6.3-astra",
    effort: "xhigh",
    turnCount: 35,
    compactionCount: 1,
    userPrompts: [
      {
        timestamp: now,
        text: "检查 PR diff 并给 code review 建议 sk-secret1234567890abcdef",
        charCount: 55,
        sessionId: "s3",
        agent: "codex",
      },
    ],
    toolCalls: Array.from({ length: 15 }, () => ({
      name: "Edit",
      outputChars: 200,
      isError: false,
    })),
    triggeredSkills: ["used-skill"],
  });

  return {
    homeDir: "/tmp/home",
    sinceMs: now - 30 * 86_400_000,
    adapters: {
      claude: {
        agent: "claude",
        available: true,
        dataDir: "/tmp/.claude",
        sessions: [s1, s2],
        mcpConfigs: [
          { name: "zombie_mcp", agent: "claude", scope: "global", toolCount: 10 },
          { name: "noisy_srv", agent: "claude", scope: "global", toolCount: 2 },
        ],
        contextFiles: [{ agent: "claude", path: "/tmp/.claude/CLAUDE.md", bytes: 400, tokensEstimate: 100 }],
        extraSkillUsage: {},
        warnings: [],
      },
      codex: {
        agent: "codex",
        available: true,
        dataDir: "/tmp/.codex",
        sessions: [s3],
        mcpConfigs: [],
        contextFiles: [],
        extraSkillUsage: {},
        warnings: [],
      },
      antigravity: {
        agent: "antigravity",
        available: false,
        dataDir: "/tmp/.gemini",
        sessions: [],
        mcpConfigs: [],
        contextFiles: [],
        extraSkillUsage: {},
        warnings: [],
      },
    },
    skills: [
      {
        id: "used-skill@1",
        name: "used-skill",
        description: "Short",
        realPath: "/tmp/skills/used-skill",
        mountPaths: [{ agent: "shared", path: "/tmp/.agents/skills/used-skill", isSymlink: false }],
        catalogTokens: 20,
        bodyTokens: 200,
      },
      {
        id: "unused-skill@1",
        name: "unused-skill",
        description: "Long ".repeat(150),
        realPath: "/tmp/skills/unused-skill",
        mountPaths: [{ agent: "claude", path: "/tmp/.claude/skills/unused-skill", isSymlink: false }],
        catalogTokens: 190,
        bodyTokens: 500,
      },
      {
        id: "unused-skill@2",
        name: "unused-skill",
        description: "Duplicate copy",
        realPath: "/tmp/other/unused-skill",
        mountPaths: [{ agent: "codex", path: "/tmp/.codex/skills/unused-skill", isSymlink: false }],
        catalogTokens: 30,
        bodyTokens: 200,
      },
    ],
    warnings: [],
  };
}

test("All five analyzers and recommendation engine produce coherent results", () => {
  const data = makeFixtureData();
  const tokenAttribution = analyzeTokenAttribution(data);
  assert.equal(tokenAttribution.compactedSessionsCount, 1);
  assert.equal(tokenAttribution.longSessionsCount, 1);
  assert.ok(tokenAttribution.cacheHitRate !== null && tokenAttribution.cacheHitRate > 0.8);

  const mcpAudit = analyzeMcpAudit(data);
  const zombie = mcpAudit.servers.find((s) => s.name === "zombie_mcp");
  const noisy = mcpAudit.servers.find((s) => s.name === "noisy_srv");
  assert.equal(zombie?.grade, "zombie");
  assert.equal(noisy?.grade, "noisy");

  const skillAudit = analyzeSkillAudit(data);
  assert.equal(skillAudit.activeCount, 1);
  assert.equal(skillAudit.unusedCount, 2);
  assert.equal(skillAudit.bloatedCount, 1);
  assert.equal(skillAudit.duplicateGroups.length, 1);

  const habitMining = analyzeHabits(data, { redact: true });
  assert.ok(habitMining.promptClusters.length >= 1);
  const joinedSamples = habitMining.promptClusters.flatMap((c) => c.samplePrompts).join(" ");
  assert.ok(!joinedSamples.includes("sk-secret1234567890abcdef"));

  const modelRouting = analyzeModelRouting(data, 30);
  // s1 & s2 are low-complexity flagship sessions; s3 is high-complexity (35 turns, 15 edits)
  assert.equal(modelRouting.flagshipSessionsCount, 3);
  assert.equal(modelRouting.offloadCandidatesCount, 2);

  const recs = buildRecommendations({
    tokenAttribution,
    mcpAudit,
    skillAudit,
    habitMining,
    modelRouting,
  });
  assert.ok(recs.some((r) => r.category === "mcp"));
  assert.ok(recs.some((r) => r.category === "skill"));
  assert.ok(recs.some((r) => r.category === "model"));
  assert.ok(recs.some((r) => r.category === "habit"));
});
