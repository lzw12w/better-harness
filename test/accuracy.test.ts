import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { scanClaudeAdapter } from "../src/adapters/claude.js";
import { isNonInteractiveSource, scanCodexAdapter } from "../src/adapters/codex.js";
import type { CollectedHarnessData } from "../src/adapters/index.js";
import { analyzeHabits } from "../src/analyzers/habit-miner.js";
import { analyzeMcpAudit } from "../src/analyzers/mcp-audit.js";
import { analyzeTokenAttribution } from "../src/analyzers/token-attribution.js";
import type { AdapterResult } from "../src/types.js";
import { IMAGE_TOKEN_ESTIMATE, isWithinPath, measureToolOutputChars } from "../src/utils/fs.js";
import { extractSlashCommandNames, isInjectedPrompt } from "../src/utils/prompts.js";
import { classifyModelTier, estimateBytesTokens, inferEffortFromModel } from "../src/utils/tokens.js";

function mkTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bh-acc-"));
}

function emptyAdapter(agent: AdapterResult["agent"]): AdapterResult {
  return {
    agent,
    available: false,
    dataDir: "",
    sessions: [],
    mcpConfigs: [],
    contextFiles: [],
    extraSkillUsage: {},
    warnings: [],
  };
}

test("isWithinPath matches the directory and its children, not sibling prefixes", () => {
  assert.equal(isWithinPath("/a/foo", "/a/foo"), true);
  assert.equal(isWithinPath("/a/foo/src", "/a/foo"), true);
  assert.equal(isWithinPath("/a/foo/src", "/a/foo/"), true);
  assert.equal(isWithinPath("/a/foobar", "/a/foo"), false);
  assert.equal(isWithinPath(undefined, "/a/foo"), false);
});

test("measureToolOutputChars counts images at token cost instead of base64 length", () => {
  const huge = "A".repeat(2_000_000);
  const chars = measureToolOutputChars([
    { type: "text", text: "hello" },
    { type: "image", source: { type: "base64", data: huge } },
  ]);
  assert.equal(chars, 5 + Math.round(IMAGE_TOKEN_ESTIMATE * 3.8));
  assert.equal(estimateBytesTokens(chars - 5), IMAGE_TOKEN_ESTIMATE);
  assert.equal(measureToolOutputChars([{ type: "input_text", text: "abc" }]), 3);
  assert.equal(measureToolOutputChars("plain"), 5);
});

test("isInjectedPrompt filters agent-injected text but keeps real prompts", () => {
  assert.equal(isInjectedPrompt("<no retained transcript delta entries>\n\n>>> TRANSCRIPT DELTA END"), true);
  assert.equal(isInjectedPrompt(">>> PARENT TURN PERMISSION CONTEXT START\n\nThe active profile"), true);
  assert.equal(isInjectedPrompt("[32] tool exec result: Script completed"), true);
  assert.equal(isInjectedPrompt("<command-message>para-qa</command-message>\n<command-name>/para-qa</command-name>"), true);
  assert.equal(isInjectedPrompt("review 下当前未提交的修改"), false);
  assert.equal(isInjectedPrompt("Explain why >>> appears in this bash snippet"), false);
  assert.deepEqual(
    extractSlashCommandNames("<command-message>x</command-message>\n<command-name>/para-qa</command-name>"),
    ["para-qa"]
  );
});

test("model tier honors effort encoded in the model name", () => {
  assert.equal(inferEffortFromModel("gemini-4-neon-xhigh"), "xhigh");
  assert.equal(inferEffortFromModel("claude-sonnet-4-5"), undefined);
  assert.equal(classifyModelTier("gemini-4-neon-xhigh"), "flagship");
  assert.equal(classifyModelTier("gemini-4-neon-high"), "flagship");
  assert.equal(classifyModelTier("gemini-4-flash-xhigh"), "light");
});

test("Claude adapter: compaction by compact_boundary only, slash-command skills, image results, project filter", () => {
  const home = mkTempHome();
  try {
    const dir = path.join(home, ".claude/projects/demo");
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString();
    const lines = [
      { type: "user", timestamp: ts, sessionId: "s1", cwd: "/work/app", message: { role: "user", content: "<command-message>para-qa</command-message>\n<command-name>/para-qa</command-name>" } },
      { type: "system", subtype: "api_error", timestamp: ts, content: "context too long, try /compact" },
      { type: "system", subtype: "compact_boundary", timestamp: ts, content: "Conversation compacted" },
      {
        type: "assistant",
        timestamp: ts,
        message: { id: "m1", model: "claude-sonnet-4-5", usage: { input_tokens: 5, output_tokens: 5 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/work/app/shot.png" } }] },
      },
      { type: "assistant", timestamp: ts, message: { id: "m2", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 }, content: [] } },
      {
        type: "user",
        timestamp: ts,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "base64", data: "B".repeat(500_000) } }] }] },
      },
    ];
    fs.writeFileSync(path.join(dir, "s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n"));

    const res = scanClaudeAdapter({ homeDir: home, sinceMs: Date.now() - 86_400_000 });
    assert.equal(res.sessions.length, 1);
    const s = res.sessions[0];
    assert.equal(s.compactionCount, 1);
    assert.ok(s.triggeredSkills.includes("para-qa"));
    assert.equal(s.userPrompts.length, 0);
    assert.equal(s.primaryModel, "claude-sonnet-4-5");
    assert.equal(estimateBytesTokens(s.toolCalls[0].outputChars), IMAGE_TOKEN_ESTIMATE);

    const filtered = scanClaudeAdapter({ homeDir: home, sinceMs: Date.now() - 86_400_000, projectFilter: "/work/ap" });
    assert.equal(filtered.sessions.length, 0);
    const kept = scanClaudeAdapter({ homeDir: home, sinceMs: Date.now() - 86_400_000, projectFilter: "/work/app" });
    assert.equal(kept.sessions.length, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex adapter: namespaced MCP calls, no codex_app rename, and SQLite-only usage split", async () => {
  const home = mkTempHome();
  try {
    const codex = path.join(home, ".codex");
    const day = path.join(codex, "sessions/2026/12/14");
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(
      path.join(codex, "config.toml"),
      `[mcp_servers.ferry]\ncommand = "ferry"\n[plugins."browser@openai-bundled"]\nenabled = true\n`
    );
    const ts = new Date().toISOString();
    const rollout = [
      { timestamp: ts, type: "session_meta", payload: { id: "jsonl-1", cwd: "/work/app" } },
      { timestamp: ts, type: "turn_context", payload: { model: "gpt-6.3-astra", effort: "medium" } },
      { timestamp: ts, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { total_tokens: 1000 }, last_token_usage: { input_tokens: 980, cached_input_tokens: 900, output_tokens: 20, total_tokens: 1000 } } } },
      { timestamp: ts, type: "response_item", payload: { type: "function_call", namespace: "mcp__ferry", name: "search", call_id: "c1", arguments: "{}" } },
      { timestamp: ts, type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: [{ type: "input_text", text: "abcd" }] } },
    ];
    fs.writeFileSync(path.join(day, "rollout-1.jsonl"), rollout.map((l) => JSON.stringify(l)).join("\n"));

    const nowMs = Date.now();
    const state = new DatabaseSync(path.join(codex, "state_5.sqlite"));
    state.exec(`CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, first_user_message TEXT, model TEXT, reasoning_effort TEXT, tokens_used INTEGER, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
      CREATE TABLE thread_dynamic_tools (thread_id TEXT, namespace TEXT, name TEXT, description TEXT, input_schema TEXT);`);
    state.prepare(`INSERT INTO threads VALUES ('sqlite-1', '/work/app', 'Old thread', NULL, 'gpt-6.3-astra', 'medium', 100000, NULL, NULL, ?, ?)`).run(nowMs, nowMs);
    state.exec(`INSERT INTO thread_dynamic_tools VALUES ('sqlite-1', 'codex_app', 'open', 'd', '{}');
      INSERT INTO thread_dynamic_tools VALUES ('sqlite-1', NULL, 'automation_update', 'd', '{}');`);
    state.close();
    const hist = new DatabaseSync(path.join(codex, "thread_history_1.sqlite"));
    hist.exec(`CREATE TABLE thread_items (thread_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER)`);
    hist.prepare(`INSERT INTO thread_items VALUES ('sqlite-1', 'mcpToolCall', ?, ?)`).run(JSON.stringify({ server: "codex_app", tool: "open", result: { content: [{ type: "text", text: "ok" }] } }), nowMs);
    hist.prepare(`INSERT INTO thread_items VALUES ('sqlite-1', 'userMessage', ?, ?)`).run(JSON.stringify({ content: [{ type: "text", text: ">>> PARENT TURN PERMISSION CONTEXT START" }, { type: "text", text: "The active permission profile has no denied paths." }] }), nowMs);
    hist.close();

    const res = await scanCodexAdapter({ homeDir: home, sinceMs: nowMs - 86_400_000 });
    const jsonl = res.sessions.find((s) => s.id === "jsonl-1");
    assert.equal(jsonl?.toolCalls[0].mcpServer, "ferry");
    assert.equal(jsonl?.toolCalls[0].outputChars, 4);

    const sq = res.sessions.find((s) => s.id === "sqlite-1");
    assert.ok(sq);
    assert.equal(sq.usageEstimated, true);
    assert.equal(sq.usage.totalTokens, 100000);
    // Measured mix from jsonl-1: 900/980 cache share of input, 20/1000 output share
    assert.equal(sq.usage.outputTokens, 2000);
    assert.equal(sq.usage.cacheReadTokens, Math.round(98000 * (900 / 980)));
    assert.equal(sq.userPrompts.length, 0);
    assert.ok(res.warnings.some((w) => w.includes("aggregate token total")));

    const names = res.mcpConfigs.map((m) => m.name);
    assert.ok(names.includes("codex_app"));
    assert.ok(!names.includes("codex_app_tools"));
    assert.ok(!names.includes("dynamic"));

    const data: CollectedHarnessData = {
      homeDir: home,
      sinceMs: 0,
      adapters: { claude: emptyAdapter("claude"), codex: res, antigravity: emptyAdapter("antigravity") },
      skills: [],
      warnings: [],
    };
    const audit = analyzeMcpAudit(data);
    const browser = audit.servers.find((s) => s.name === "browser");
    assert.equal(browser?.grade, "idle");
    assert.equal(browser?.estimatedWasteTokens, 0);
    assert.equal(audit.servers.find((s) => s.name === "codex_app")?.callCount, 1);
    assert.equal(audit.servers.find((s) => s.name === "ferry")?.grade, "healthy");

    const ta = analyzeTokenAttribution(data);
    assert.equal(ta.estimatedUsageSessions, 1);
    const codexTax = ta.staticContextTax.find((t) => t.agent === "codex");
    // ferry (2000 fallback) + codex_app (measured); the browser plugin adds nothing
    assert.equal(codexTax?.mcpSchemaTokensPerTurn, 2000 + (res.mcpConfigs.find((m) => m.name === "codex_app")?.schemaTokensEstimate ?? 0));

    assert.equal(analyzeHabits(data, { redact: true }).analyzedPrompts, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Claude adapter folds sub-agent logs into the parent and keeps only user-typed prompts", () => {
  const home = mkTempHome();
  try {
    const dir = path.join(home, ".claude/projects/demo");
    fs.mkdirSync(path.join(dir, "p1/subagents"), { recursive: true });
    const ts = new Date().toISOString();
    const usage = { input_tokens: 10, output_tokens: 5 };
    const parent = [
      { type: "user", timestamp: ts, sessionId: "p1", cwd: "/work/app", message: { role: "user", content: '<pasted_content id="7c97">修一下登录页的崩溃</pasted_content>' } },
      { type: "user", timestamp: ts, sessionId: "p1", isMeta: true, message: { role: "user", content: [{ type: "text", text: "You are reviewing for **recall** at extra-high effort." }] } },
      { type: "assistant", timestamp: ts, sessionId: "p1", message: { id: "a1", model: "claude-opus-4-6", usage, content: [] } },
    ];
    const sub = [
      { type: "user", timestamp: ts, sessionId: "p1", isSidechain: true, message: { role: "user", content: "Search the repo for the login crash" } },
      { type: "assistant", timestamp: ts, sessionId: "p1", isSidechain: true, message: { id: "b1", model: "claude-haiku-4-5", usage, content: [{ type: "tool_use", id: "t1", name: "Grep", input: {} }] } },
    ];
    fs.writeFileSync(path.join(dir, "p1.jsonl"), parent.map((l) => JSON.stringify(l)).join("\n"));
    fs.writeFileSync(path.join(dir, "p1/subagents/agent-x.jsonl"), sub.map((l) => JSON.stringify(l)).join("\n"));

    const res = scanClaudeAdapter({ homeDir: home, sinceMs: Date.now() - 86_400_000 });
    assert.equal(res.sessions.length, 1);
    const s = res.sessions[0];
    assert.equal(s.id, "p1");
    assert.equal(s.usage.totalTokens, 30);
    assert.equal(s.turnCount, 2);
    assert.equal(s.primaryModel, "claude-opus-4-6");
    assert.deepEqual(s.toolCalls.map((t) => t.name), ["Grep"]);
    assert.deepEqual(s.userPrompts.map((p) => p.text), ["修一下登录页的崩溃"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex sub-agent and exec threads are excluded from habit mining", async () => {
  assert.equal(isNonInteractiveSource("exec"), true);
  assert.equal(isNonInteractiveSource({ subagent: { other: "guardian" } }), true);
  assert.equal(isNonInteractiveSource("vscode"), false);

  const home = mkTempHome();
  try {
    const codex = path.join(home, ".codex");
    const day = path.join(codex, "sessions/2026/12/14");
    fs.mkdirSync(day, { recursive: true });
    const ts = new Date().toISOString();
    const prompt = "你是 Mission Runner 的开发 Worker，请完成本次任务并运行测试";
    const rollout = (id: string, source: unknown) =>
      [
        { timestamp: ts, type: "session_meta", payload: { id, cwd: "/work/app", source } },
        { timestamp: ts, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } },
      ]
        .map((l) => JSON.stringify(l))
        .join("\n");
    fs.writeFileSync(path.join(day, "rollout-a.jsonl"), rollout("exec-1", "exec"));
    fs.writeFileSync(path.join(day, "rollout-b.jsonl"), rollout("sub-1", { subagent: { thread_spawn: { parent_thread_id: "x" } } }));
    fs.writeFileSync(path.join(day, "rollout-c.jsonl"), rollout("exec-2", "exec"));

    const nowMs = Date.now();
    const state = new DatabaseSync(path.join(codex, "state_5.sqlite"));
    state.exec(`CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, first_user_message TEXT, model TEXT, reasoning_effort TEXT, tokens_used INTEGER, created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, source TEXT);`);
    state.prepare(`INSERT INTO threads VALUES ('guardian-1', '/work/app', 'g', NULL, 'gpt-6.3-astra', 'low', 5000, NULL, NULL, ?, ?, '{"subagent":{"other":"guardian"}}')`).run(nowMs, nowMs);
    state.close();
    const hist = new DatabaseSync(path.join(codex, "thread_history_1.sqlite"));
    hist.exec(`CREATE TABLE thread_items (thread_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER)`);
    hist.prepare(`INSERT INTO thread_items VALUES ('guardian-1', 'userMessage', ?, ?)`).run(JSON.stringify({ content: [{ type: "text", text: prompt }] }), nowMs);
    hist.close();

    const res = await scanCodexAdapter({ homeDir: home, sinceMs: nowMs - 86_400_000 });
    assert.deepEqual(res.warnings.filter((w) => w.startsWith("Failed")), []);
    for (const id of ["exec-1", "exec-2", "sub-1", "guardian-1"]) {
      assert.equal(res.sessions.find((s) => s.id === id)?.nonInteractive, true, id);
    }
    assert.equal(res.sessions.find((s) => s.id === "exec-1")?.userPrompts.length, 1);

    const data: CollectedHarnessData = {
      homeDir: home,
      sinceMs: 0,
      adapters: { claude: emptyAdapter("claude"), codex: res, antigravity: emptyAdapter("antigravity") },
      skills: [],
      warnings: [],
    };
    const habits = analyzeHabits(data, { redact: true });
    assert.equal(habits.analyzedPrompts, 0);
    assert.equal(habits.promptClusters.length, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
