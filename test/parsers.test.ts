import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { scanAntigravityAdapter } from "../src/adapters/antigravity.js";
import { scanClaudeAdapter } from "../src/adapters/claude.js";
import { scanCodexAdapter } from "../src/adapters/codex.js";
import { scanInstalledSkills } from "../src/adapters/skills-scanner.js";
import { parseSkillFrontmatter, unquoteJsonString } from "../src/utils/fs.js";
import { parseToml } from "../src/utils/toml.js";

function mkTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bh-test-"));
}

test("parseToml parses Codex config sections, quoted keys, and [[skills.config]]", () => {
  const raw = `
# comment
model = "gpt-6.3-astra"
[mcp_servers.ferry]
command = "ferry"
[plugins."browser@openai-bundled"]
enabled = true
[projects."/Users/demo/app"]
trust_level = "trusted"
[[skills.config]]
path = "/tmp/my-skill/SKILL.md"
enabled = false
`;
  const parsed = parseToml(raw);
  assert.equal(parsed.model, "gpt-6.3-astra");
  assert.ok((parsed.mcp_servers as Record<string, unknown>).ferry);
  const plugins = parsed.plugins as Record<string, Record<string, unknown>>;
  assert.equal(plugins["browser@openai-bundled"].enabled, true);
  const skills = parsed.skills as { config: Array<Record<string, unknown>> };
  assert.equal(skills.config[0].enabled, false);
});

test("parseSkillFrontmatter and unquoteJsonString handle multiline and double-quoted args", () => {
  const fm = parseSkillFrontmatter(`---
name: demo-skill
description: >
  Line one
  line two
---
# Body`);
  assert.equal(fm.name, "demo-skill");
  assert.equal(fm.description, "Line one line two");
  assert.equal(unquoteJsonString('"\\"figma_figma\\""'), "figma_figma");
});

test("Claude adapter deduplicates streaming message.id and attributes tool_result + MCPs", () => {
  const home = mkTempHome();
  try {
    fs.mkdirSync(path.join(home, ".claude/projects/demo"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: { figma: { command: "npx" } },
        skillUsage: { "code-review": { usageCount: 4, lastUsedAt: Date.now() } },
      })
    );
    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({
        type: "user",
        timestamp: nowIso,
        sessionId: "sess-1",
        cwd: "/tmp/proj",
        message: { role: "user", content: "Check figma design and run tests" },
      }),
      // Two streaming chunks sharing message.id "m1"
      JSON.stringify({
        type: "assistant",
        timestamp: nowIso,
        sessionId: "sess-1",
        message: {
          id: "m1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 1000,
            output_tokens: 20,
          },
          content: [
            {
              type: "tool_use",
              id: "tu1",
              name: "mcp__Claude_Browser__preview_eval",
              input: {},
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: nowIso,
        sessionId: "sess-1",
        message: {
          id: "m1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 10,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 1000,
            output_tokens: 50,
          },
          content: [
            {
              type: "tool_use",
              id: "tu1",
              name: "mcp__Claude_Browser__preview_eval",
              input: {},
            },
            {
              type: "tool_use",
              id: "tu2",
              name: "Read",
              input: { file_path: "/Users/x/.claude/skills/my-skill/SKILL.md" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        timestamp: nowIso,
        sessionId: "sess-1",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu1", content: "x".repeat(400), is_error: true }],
        },
      }),
    ];
    fs.writeFileSync(
      path.join(home, ".claude/projects/demo/sess-1.jsonl"),
      lines.join("\n")
    );

    const res = scanClaudeAdapter({
      homeDir: home,
      sinceMs: Date.now() - 86_400_000,
    });
    assert.equal(res.available, true);
    assert.equal(res.sessions.length, 1);
    const s = res.sessions[0];
    // Should count m1 only once with final output_tokens=50
    assert.equal(s.usage.outputTokens, 50);
    assert.equal(s.usage.inputTokens, 10);
    assert.equal(s.usage.cacheReadTokens, 1000);
    assert.equal(s.toolCalls.length, 2);
    assert.equal(s.toolCalls[0].mcpServer, "Claude_Browser");
    assert.equal(s.toolCalls[0].outputChars, 400);
    assert.equal(s.toolCalls[0].isError, true);
    assert.ok(s.triggeredSkills.includes("my-skill"));
    assert.ok(res.mcpConfigs.some((m) => m.name === "Claude_Browser" && m.scope === "dynamic"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Antigravity adapter handles 0-byte mcp_config.json, quoted MCP args, and SKILL.md reads", () => {
  const home = mkTempHome();
  try {
    fs.mkdirSync(path.join(home, ".gemini/config"), { recursive: true });
    fs.writeFileSync(path.join(home, ".gemini/config/mcp_config.json"), "");
    fs.mkdirSync(path.join(home, ".gemini/antigravity/mcp/figma_figma"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".gemini/antigravity/mcp/figma_figma/get_screenshot.json"),
      "{}".repeat(200)
    );
    const logDir = path.join(home, ".gemini/antigravity/brain/conv-1/.system_generated/logs");
    fs.mkdirSync(logDir, { recursive: true });
    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({ type: "USER_INPUT", created_at: nowIso, content: "Inspect Figma button" }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: nowIso,
        model: "gemini-4-neon-high",
        input_tokens: 500,
        cache_read_tokens: 2000,
        output_tokens: 150,
        tool_calls: [
          {
            name: "call_mcp_tool",
            args: { ServerName: '"figma_figma"', ToolName: '"get_screenshot"' },
          },
          {
            name: "read_file",
            args: { Path: "/Users/x/.gemini/config/skills/figma-design/SKILL.md" },
          },
        ],
      }),
      JSON.stringify({ type: "GENERIC", created_at: nowIso, content: "A".repeat(800) }),
    ];
    fs.writeFileSync(path.join(logDir, "transcript.jsonl"), lines.join("\n"));

    const res = scanAntigravityAdapter({
      homeDir: home,
      sinceMs: Date.now() - 86_400_000,
    });
    assert.equal(res.available, true);
    assert.equal(res.sessions.length, 1);
    const s = res.sessions[0];
    assert.equal(s.usage.inputTokens, 500);
    assert.equal(s.usage.cacheReadTokens, 2000);
    assert.equal(s.usage.totalTokens, 2650);
    assert.equal(s.toolCalls[0].mcpServer, "figma_figma");
    assert.equal(s.toolCalls[0].mcpTool, "get_screenshot");
    assert.equal(s.toolCalls[0].outputChars, 800);
    assert.ok(s.triggeredSkills.includes("figma-design"));
    assert.equal(res.mcpConfigs[0].toolCount, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex adapter deduplicates token_count events and skills scanner warns on broken symlinks", async () => {
  const home = mkTempHome();
  try {
    fs.mkdirSync(path.join(home, ".codex/sessions/2026/12/14"), { recursive: true });
    fs.mkdirSync(path.join(home, ".agents/skills/good-skill"), { recursive: true });
    fs.writeFileSync(
      path.join(home, ".agents/skills/good-skill/SKILL.md"),
      "---\nname: good-skill\ndescription: Crisp description\n---\n# Body"
    );
    fs.mkdirSync(path.join(home, ".claude/skills"), { recursive: true });
    fs.symlinkSync(
      path.join(home, ".agents/skills/nonexistent"),
      path.join(home, ".claude/skills/broken-link")
    );

    const skillRes = scanInstalledSkills(home);
    assert.equal(skillRes.skills.length, 1);
    assert.ok(skillRes.warnings.some((w) => w.includes("Broken skill symlink")));

    const nowIso = new Date().toISOString();
    const lines = [
      JSON.stringify({
        timestamp: nowIso,
        type: "session_meta",
        payload: { id: "thread-1", cwd: "/tmp/app" },
      }),
      JSON.stringify({
        timestamp: nowIso,
        type: "turn_context",
        payload: { model: "gpt-6.3-astra", effort: "xhigh" },
      }),
      JSON.stringify({
        timestamp: nowIso,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 1200 },
            last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 200, total_tokens: 1200 },
          },
        },
      }),
      // Duplicate token_count with same cumulative total_tokens=1200
      JSON.stringify({
        timestamp: nowIso,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: { total_tokens: 1200 },
            last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 200, total_tokens: 1200 },
          },
        },
      }),
    ];
    fs.writeFileSync(
      path.join(home, ".codex/sessions/2026/12/14/rollout-1.jsonl"),
      lines.join("\n")
    );

    const codexRes = await scanCodexAdapter({
      homeDir: home,
      sinceMs: Date.now() - 86_400_000,
    });
    assert.equal(codexRes.sessions.length, 1);
    assert.equal(codexRes.sessions[0].usage.totalTokens, 1200);
    assert.equal(codexRes.sessions[0].usage.inputTokens, 200);
    assert.equal(codexRes.sessions[0].usage.cacheReadTokens, 800);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
