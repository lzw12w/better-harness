import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeInsightsNarrative } from "../src/analyzers/insights-builder.js";
import { extractSessionTranscript } from "../src/commands/transcript.js";
import { formatHtmlReport } from "../src/formatters/html.js";
import type { FullAuditReport } from "../src/types.js";
import { emptyUsage } from "../src/utils/tokens.js";

test("extractSessionTranscript extracts head_tail blocks and redacts secrets across agents", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bh-transcript-"));
  try {
    // 1. Claude session
    fs.mkdirSync(path.join(home, ".claude/projects/demo"), { recursive: true });
    const claudeLines = [
      JSON.stringify({
        type: "user",
        sessionId: "c-1",
        message: { role: "user", content: "Start task with sk-secret1234567890abcd" },
      }),
      ...Array.from({ length: 12 }, (_, i) =>
        JSON.stringify({
          type: "assistant",
          sessionId: "c-1",
          message: {
            id: `m-${i}`,
            content: [{ type: "text", text: `Middle step ${i} `.repeat(20) }],
          },
        })
      ),
      JSON.stringify({
        type: "user",
        sessionId: "c-1",
        message: { role: "user", content: "Final confirmation looks great!" },
      }),
    ];
    fs.writeFileSync(
      path.join(home, ".claude/projects/demo/c-1.jsonl"),
      claudeLines.join("\n")
    );

    const claudeRes = await extractSessionTranscript({
      agent: "claude",
      sessionId: "c-1",
      mode: "head_tail",
      maxChars: 900,
      redact: true,
      homeDir: home,
    });
    assert.equal(claudeRes.truncated, true);
    assert.ok(claudeRes.transcript.includes("Start task"));
    assert.ok(!claudeRes.transcript.includes("sk-secret1234567890abcd"));
    assert.ok(claudeRes.transcript.includes("truncated"));
    assert.ok(claudeRes.transcript.includes("Final confirmation looks great!"));

    // 2. Antigravity session
    const agDir = path.join(home, ".gemini/antigravity/brain/ag-1/.system_generated/logs");
    fs.mkdirSync(agDir, { recursive: true });
    fs.writeFileSync(
      path.join(agDir, "transcript.jsonl"),
      [
        JSON.stringify({ type: "USER_INPUT", content: "Fix bug in router" }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          thinking: "Inspecting files",
          tool_calls: [{ name: "read_file", args: { Path: "/tmp/a.ts" } }],
        }),
      ].join("\n")
    );
    const agRes = await extractSessionTranscript({
      agent: "antigravity",
      sessionId: "ag-1",
      homeDir: home,
    });
    assert.ok(agRes.transcript.includes("Fix bug in router"));
    assert.ok(agRes.transcript.includes("[tool: read_file]"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("normalizeInsightsNarrative handles legacy awesome-skills/insights aliases", () => {
  const norm = normalizeInsightsNarrative({
    codex_native_dimensions: {
      instruction_handling: { summary: "Followed rules", examples: ["ex1"] },
    },
    what_works: {
      intro: "Good",
      impressive_workflows: [{ title: "Batch QA", description: "Fast" }],
    },
    friction_analysis: {
      intro: "Friction",
      categories: [{ category: "Bloat", description: "Big reads", examples: ["ex2"] }],
    },
    suggestions: {
      claude_md_additions: [{ target_file: "CLAUDE.md", addition: "## Rule", why: "Why" }],
      features_to_try: [{ feature: "Subagents", one_liner: "Fast", why_for_you: "Saves $", example_code: "run" }],
    },
  });

  assert.equal(norm.execution_dimensions?.instruction_handling?.summary, "Followed rules");
  assert.equal(norm.execution_strengths?.impressive_workflows?.[0]?.title, "Batch QA");
  assert.equal(norm.reliability_risks?.categories?.[0]?.category, "Bloat");
  assert.equal(norm.suggestions?.guidance_file_additions?.[0]?.target_file, "CLAUDE.md");
  assert.equal(norm.suggestions?.capabilities_to_try?.[0]?.capability, "Subagents");
  assert.equal(norm.suggestions?.capabilities_to_try?.[0]?.example, "run");
});

test("formatHtmlReport renders offline HTML with harness + insights sections and escapes XSS", () => {
  const report: FullAuditReport = {
    generatedAt: "2026-12-15T12:00:00.000Z",
    windowDays: 30,
    agents: {
      claude: { available: true, dataDir: "/tmp/.claude", sessions: 1 },
      codex: { available: false, dataDir: "/tmp/.codex", sessions: 0 },
      antigravity: { available: false, dataDir: "/tmp/.gemini", sessions: 0 },
    },
    summary: {
      totalSessions: 1,
      totalTurns: 5,
      totalTokens: 50000,
      estimatedCostUsd: 0.5,
      cacheHitRate: 0.9,
      estimatedMonthlySavingsUsd: 12,
    },
    tokenAttribution: {
      totalUsage: { ...emptyUsage(), totalTokens: 50000 },
      estimatedCostUsd: 0.5,
      cacheHitRate: 0.9,
      byAgent: {
        claude: { sessions: 1, turns: 5, usage: { ...emptyUsage(), totalTokens: 50000 }, estimatedCostUsd: 0.5, cacheHitRate: 0.9 },
        codex: { sessions: 0, turns: 0, usage: emptyUsage(), estimatedCostUsd: 0, cacheHitRate: null },
        antigravity: { sessions: 0, turns: 0, usage: emptyUsage(), estimatedCostUsd: 0, cacheHitRate: null },
      },
      byModel: [{ model: "claude-opus-4-6", agent: "claude", tier: "flagship", sessions: 1, turns: 5, usage: { ...emptyUsage(), totalTokens: 50000 }, estimatedCostUsd: 0.5 }],
      byProject: [{ projectPath: "/tmp/proj", sessions: 1, turns: 5, totalTokens: 50000, estimatedCostUsd: 0.5 }],
      byDay: [{ date: "2026-12-15", sessions: 1, turns: 5, totalTokens: 50000, estimatedCostUsd: 0.5 }],
      staticContextTax: [],
      toolBloat: [{ toolName: "Read", callCount: 5, errorCount: 0, errorRate: 0, totalOutputChars: 1000, estimatedOutputTokens: 263, avgOutputTokens: 52, maxOutputTokens: 100 }],
      expensiveSessions: [{ id: "s1", agent: "claude", title: "<script>alert(1)</script>", primaryModel: "claude-opus-4-6", turnCount: 5, compactionCount: 0, totalTokens: 50000, estimatedCostUsd: 0.5, cacheHitRate: 0.9 }],
      compactedSessionsCount: 0,
      longSessionsCount: 0,
    },
    mcpAudit: {
      servers: [
        {
          name: "figma",
          agent: "claude",
          scope: "global",
          toolCount: 4,
          schemaTokensEstimate: 2500,
          schemaEstimated: false,
          probeStatus: "probed",
          heaviestTools: [{ name: "get_design", schemaTokens: 1200 }],
          turnsExposed: 5,
          estimatedSchemaTaxTokens: 12500,
          callCount: 0,
          errorCount: 0,
          totalResponseTokens: 0,
          avgResponseTokens: 0,
          topTools: [],
          grade: "zombie",
          estimatedWasteTokens: 12500,
          estimatedWasteUsd: 0.01,
        },
      ],
      totalSchemaTokensPerTurn: 2500,
      totalEstimatedSchemaTaxTokens: 12500,
      totalEstimatedWasteTokens: 12500,
      zombieCount: 1,
      lowRoiCount: 0,
      noisyCount: 0,
    },
    skillAudit: {
      totalInstalled: 1,
      activeCount: 0,
      lowUseCount: 0,
      unusedCount: 1,
      bloatedCount: 0,
      duplicateGroups: [],
      unusedCatalogTaxPerTurn: 40,
      estimatedUnusedCatalogTokens: 200,
      skills: [],
    },
    habitMining: {
      analyzedPrompts: 10,
      promptClusters: [],
      commandPatterns: [],
    },
    modelRouting: {
      totalSessionsEvaluated: 1,
      flagshipSessionsCount: 1,
      xhighSessionsCount: 0,
      offloadCandidatesCount: 1,
      offloadableShare: 1,
      estimatedMonthlySavingsUsd: 12,
      byBucket: [],
      topCandidates: [],
    },
    recommendations: [],
    insights: {
      at_a_glance: { whats_working: "Fast caching" },
      reliability_risks: { categories: [{ category: "XSS Test", description: "<img src=x onerror=alert(1)>" }] },
      fun_ending: { headline: "Clean exit", detail: "Zero leaks" },
    },
    warnings: [],
  };

  const html = formatHtmlReport(report);
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  assert.ok(html.includes("probed"));
  assert.ok(html.includes("get_design(1200t)"));
  assert.ok(html.includes("Fast caching"));
  assert.ok(html.includes("Clean exit"));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(!html.includes("<img src=x onerror=alert(1)>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});
