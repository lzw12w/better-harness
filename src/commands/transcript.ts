import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentId } from "../types.js";
import { parseJsonl, unquoteJsonString, walkFiles } from "../utils/fs.js";
import { redactSensitiveText } from "../utils/redaction.js";
import { openReadOnlySqlite } from "../utils/sqlite.js";

export type TranscriptMode = "head_tail" | "head" | "tail";

export interface ExtractedTranscript {
  sessionId: string;
  agent: AgentId;
  totalBlocks: number;
  truncated: boolean;
  transcript: string;
}

function formatBlock(role: string, text: string): string {
  const clean = text.trim();
  if (!clean) return "";
  return `[${role}]\n${clean}`;
}

function truncateBlocks(
  blocks: string[],
  mode: TranscriptMode,
  maxChars: number
): { text: string; truncated: boolean } {
  const nonEmpty = blocks.map((b) => b.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return { text: "", truncated: false };

  const joined = nonEmpty.join("\n\n");
  if (joined.length <= maxChars) {
    return { text: joined, truncated: false };
  }

  if (mode === "head") {
    const out: string[] = [];
    let len = 0;
    for (const b of nonEmpty) {
      if (len > 0 && len + b.length + 2 > maxChars) break;
      out.push(b);
      len += b.length + 2;
    }
    const omitted = Math.max(0, nonEmpty.length - out.length);
    if (omitted > 0) out.push(`[... truncated ${omitted} trailing blocks ...]`);
    return { text: out.join("\n\n"), truncated: true };
  }

  if (mode === "tail") {
    const out: string[] = [];
    let len = 0;
    for (let i = nonEmpty.length - 1; i >= 0; i--) {
      const b = nonEmpty[i];
      if (len > 0 && len + b.length + 2 > maxChars) break;
      out.unshift(b);
      len += b.length + 2;
    }
    const omitted = Math.max(0, nonEmpty.length - out.length);
    if (omitted > 0) out.unshift(`[... truncated ${omitted} earlier blocks ...]`);
    return { text: out.join("\n\n"), truncated: true };
  }

  // head_tail: 30% head, 70% tail without splitting individual blocks
  const headBudget = Math.floor(maxChars * 0.3);
  const tailBudget = Math.max(0, maxChars - headBudget - 60);

  const headBlocks: string[] = [];
  let headLen = 0;
  let headEndIdx = 0;
  for (let i = 0; i < nonEmpty.length; i++) {
    const b = nonEmpty[i];
    if (headLen > 0 && headLen + b.length + 2 > headBudget) break;
    headBlocks.push(b);
    headLen += b.length + 2;
    headEndIdx = i + 1;
  }

  const tailBlocks: string[] = [];
  let tailLen = 0;
  let tailStartIdx = nonEmpty.length;
  for (let i = nonEmpty.length - 1; i >= headEndIdx; i--) {
    const b = nonEmpty[i];
    if (tailLen > 0 && tailLen + b.length + 2 > tailBudget) break;
    tailBlocks.unshift(b);
    tailLen += b.length + 2;
    tailStartIdx = i;
  }

  const omitted = Math.max(0, tailStartIdx - headEndIdx);
  if (omitted === 0) {
    return {
      text: [...headBlocks, ...tailBlocks].join("\n\n"),
      truncated: false,
    };
  }

  return {
    text: [
      ...headBlocks,
      `[... truncated ${omitted} middle blocks ...]`,
      ...tailBlocks,
    ].join("\n\n"),
    truncated: true,
  };
}

function extractClaudeBlocks(homeDir: string, sessionId: string): string[] {
  const projectsDir = path.join(homeDir, ".claude", "projects");
  const files = walkFiles(projectsDir, (f) => f.endsWith(".jsonl"), 4);

  let targetFile = files.find((f) => path.basename(f, ".jsonl") === sessionId);
  if (!targetFile) {
    // Fallback: match sessionId inside first few lines
    for (const f of files) {
      let matched = false;
      let checked = 0;
      parseJsonl<Record<string, unknown>>(f, (obj) => {
        if (checked++ > 10) return;
        if (obj.sessionId === sessionId) matched = true;
      });
      if (matched) {
        targetFile = f;
        break;
      }
    }
  }
  if (!targetFile) return [];

  const blocks: string[] = [];
  const seenAssistant = new Set<string>();

  parseJsonl<Record<string, unknown>>(targetFile, (entry) => {
    const msg = entry.message as Record<string, unknown> | undefined;
    if (!msg) return;
    if (entry.type === "user") {
      if (typeof msg.content === "string") {
        const b = formatBlock("USER", msg.content);
        if (b) blocks.push(b);
      } else if (Array.isArray(msg.content)) {
        const parts: string[] = [];
        for (const c of msg.content as Array<Record<string, unknown>>) {
          if (c.type === "text" && typeof c.text === "string") {
            parts.push(c.text);
          } else if (c.type === "tool_result" && c.is_error) {
            const errStr =
              typeof c.content === "string"
                ? c.content
                : JSON.stringify(c.content ?? "");
            parts.push(`[tool_error] ${errStr.slice(0, 300)}`);
          }
        }
        const b = formatBlock("USER", parts.join("\n"));
        if (b) blocks.push(b);
      }
    } else if (entry.type === "assistant") {
      const msgId = String(msg.id ?? entry.uuid ?? blocks.length);
      if (seenAssistant.has(msgId)) {
        // Keep updating isn't needed if we only want text/tools; replace last if same id?
        // Simpler: only append unique tool markers & final text by tracking last idx.
      }
      seenAssistant.add(msgId);
      const parts: string[] = [];
      if (typeof msg.content === "string") {
        parts.push(msg.content);
      } else if (Array.isArray(msg.content)) {
        for (const c of msg.content as Array<Record<string, unknown>>) {
          if (c.type === "text" && typeof c.text === "string") {
            parts.push(c.text);
          } else if (c.type === "tool_use" && typeof c.name === "string") {
            parts.push(`[tool: ${c.name}]`);
          }
        }
      }
      const b = formatBlock("ASSISTANT", parts.join("\n"));
      if (b) blocks.push(b);
    }
  });

  return blocks;
}

async function extractCodexBlocks(homeDir: string, sessionId: string): Promise<string[]> {
  const dataDir = path.join(homeDir, ".codex");
  const files = [
    ...walkFiles(path.join(dataDir, "sessions"), (f) => f.endsWith(".jsonl"), 5),
    ...walkFiles(path.join(dataDir, "archived_sessions"), (f) => f.endsWith(".jsonl"), 5),
  ];

  const targetFile = files.find((f) => f.includes(sessionId));
  const blocks: string[] = [];

  if (targetFile) {
    parseJsonl<Record<string, unknown>>(targetFile, (line) => {
      const payload = (line.payload ?? {}) as Record<string, unknown>;
      if (line.type !== "response_item") return;
      if (payload.type === "message") {
        const role = String(payload.role ?? "user").toUpperCase();
        const contentArr = Array.isArray(payload.content)
          ? (payload.content as Array<Record<string, unknown>>)
          : [];
        const text = contentArr
          .map((c) => (typeof c.text === "string" ? c.text : ""))
          .filter(Boolean)
          .join("\n");
        const b = formatBlock(role, text);
        if (b) blocks.push(b);
      } else if (payload.type === "agent_message" && typeof payload.message === "string") {
        const b = formatBlock("ASSISTANT", payload.message);
        if (b) blocks.push(b);
      } else if (payload.type === "function_call" || payload.type === "custom_tool_call") {
        blocks.push(`[ASSISTANT]\n[tool: ${String(payload.name ?? payload.type)}]`);
      }
    });
    if (blocks.length > 0) return blocks;
  }

  // Fallback to thread_history_1.sqlite
  const histPath = path.join(dataDir, "thread_history_1.sqlite");
  const { db } = await openReadOnlySqlite(histPath);
  if (!db) return blocks;

  try {
    const rows = db
      .prepare(
        `SELECT item_type, item_json FROM thread_items
         WHERE thread_id = ?
           AND item_type IN ('userMessage','agentMessage','commandExecution','mcpToolCall','fileChange')
         ORDER BY rollout_ordinal ASC`
      )
      .all(sessionId);

    for (const r of rows) {
      let item: Record<string, unknown> = {};
      try {
        item = JSON.parse(String(r.item_json ?? "{}")) as Record<string, unknown>;
      } catch {
        continue;
      }
      const itemType = String(r.item_type);
      if (itemType === "userMessage") {
        const contentArr = Array.isArray(item.content)
          ? (item.content as Array<Record<string, unknown>>)
          : [];
        const text = contentArr
          .map((c) => (typeof c.text === "string" ? c.text : ""))
          .filter(Boolean)
          .join("\n");
        const b = formatBlock("USER", text);
        if (b) blocks.push(b);
      } else if (itemType === "agentMessage" && typeof item.text === "string") {
        const b = formatBlock("ASSISTANT", item.text);
        if (b) blocks.push(b);
      } else if (itemType === "commandExecution") {
        const cmd = typeof item.command === "string" ? item.command.slice(0, 140) : "";
        const exitCode = Number(item.exitCode ?? 0);
        const errTag = exitCode !== 0 ? ` (exit ${exitCode})` : "";
        blocks.push(`[TOOL exec] ${cmd}${errTag}`);
      } else if (itemType === "mcpToolCall") {
        blocks.push(`[TOOL mcp:${String(item.server ?? "")}.${String(item.tool ?? "")}]`);
      } else if (itemType === "fileChange") {
        blocks.push("[TOOL fileChange]");
      }
    }
  } finally {
    db.close();
  }

  return blocks;
}

function extractAntigravityBlocks(homeDir: string, sessionId: string): string[] {
  const transcriptPath = path.join(
    homeDir,
    ".gemini",
    "antigravity",
    "brain",
    sessionId,
    ".system_generated",
    "logs",
    "transcript.jsonl"
  );
  if (!fs.existsSync(transcriptPath)) return [];

  const blocks: string[] = [];
  parseJsonl<Record<string, unknown>>(transcriptPath, (line) => {
    if (line.type === "USER_INPUT" && typeof line.content === "string") {
      const b = formatBlock("USER", line.content);
      if (b) blocks.push(b);
    } else if (line.type === "PLANNER_RESPONSE") {
      const parts: string[] = [];
      if (typeof line.thinking === "string" && line.thinking.trim()) {
        parts.push(`(thinking: ${line.thinking.trim().slice(0, 220)})`);
      }
      if (Array.isArray(line.tool_calls)) {
        for (const tc of line.tool_calls as Array<Record<string, unknown>>) {
          const name = String(tc.name ?? "tool");
          if (name === "call_mcp_tool") {
            const args = (tc.args ?? {}) as Record<string, unknown>;
            parts.push(
              `[tool: mcp:${unquoteJsonString(args.ServerName)}.${unquoteJsonString(args.ToolName)}]`
            );
          } else {
            parts.push(`[tool: ${name}]`);
          }
        }
      }
      const b = formatBlock("ASSISTANT", parts.join("\n"));
      if (b) blocks.push(b);
    } else if (line.type === "GENERIC" && typeof line.content === "string") {
      const c = line.content.trim();
      if (c.includes("Command exited with code 1") || c.startsWith("Error:")) {
        blocks.push(`[TOOL_ERROR] ${c.slice(0, 280)}`);
      }
    }
  });

  return blocks;
}

export async function extractSessionTranscript(options: {
  agent: AgentId;
  sessionId: string;
  mode?: TranscriptMode;
  maxChars?: number;
  redact?: boolean;
  homeDir?: string;
}): Promise<ExtractedTranscript> {
  const homeDir = options.homeDir ?? os.homedir();
  const mode = options.mode ?? "head_tail";
  const maxChars = options.maxChars ?? 18_000;
  const redact = options.redact ?? true;

  let blocks: string[] = [];
  if (options.agent === "claude") {
    blocks = extractClaudeBlocks(homeDir, options.sessionId);
  } else if (options.agent === "codex") {
    blocks = await extractCodexBlocks(homeDir, options.sessionId);
  } else {
    blocks = extractAntigravityBlocks(homeDir, options.sessionId);
  }

  const processed = redact ? blocks.map((b) => redactSensitiveText(b)) : blocks;
  const res = truncateBlocks(processed, mode, maxChars);

  return {
    sessionId: options.sessionId,
    agent: options.agent,
    totalBlocks: processed.length,
    truncated: res.truncated,
    transcript: res.text,
  };
}
