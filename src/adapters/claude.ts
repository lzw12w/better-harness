import fs from "node:fs";
import path from "node:path";
import type {
  AdapterResult,
  ContextFileRecord,
  McpServerConfig,
  SessionRecord,
  TokenUsage,
  ToolCallRecord,
  TurnRecord,
  UserPromptRecord,
} from "../types.js";
import {
  extractCommandPrefix,
  extractMcpTransport,
  isWithinPath,
  measureToolOutputChars,
  normalizeTimestamp,
  parseJsonl,
  safeReadJson,
  safeReadText,
  walkFiles,
} from "../utils/fs.js";
import { extractSlashCommandNames, isInjectedPrompt, stripPromptWrappers } from "../utils/prompts.js";
import { addUsage, emptyUsage, estimateTokens } from "../utils/tokens.js";

interface ClaudeRawUsage {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
  output_tokens_details?: {
    thinking_tokens?: number;
  };
}

interface ClaudeContentBlock {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  text?: string;
}

interface ClaudeJsonlEntry {
  type?: string;
  subtype?: string;
  isCompactSummary?: boolean;
  /** Sub-agent (Task tool) traffic; prompts are written by the parent agent. */
  isSidechain?: boolean;
  /** Harness-injected content such as an expanded skill body. */
  isMeta?: boolean;
  uuid?: string;
  sessionId?: string;
  timestamp?: unknown;
  cwd?: string;
  customTitle?: string;
  title?: string;
  message?: {
    id?: string;
    role?: string;
    model?: string;
    usage?: ClaudeRawUsage;
    content?: string | ClaudeContentBlock[];
  };
  effort?: string;
}

function normalizeClaudeUsage(raw: ClaudeRawUsage | undefined): TokenUsage {
  if (!raw) return emptyUsage();
  const rawInput = raw.input_tokens ?? 0;
  const cacheWrite = raw.cache_creation_input_tokens ?? 0;
  const cacheRead = raw.cache_read_input_tokens ?? 0;
  const outputTokens = raw.output_tokens ?? 0;
  const reasoningTokens = raw.output_tokens_details?.thinking_tokens ?? 0;

  // Handle both standard Anthropic API (input_tokens = fresh only)
  // and normalized gateways (input_tokens = total input including cached).
  let freshInput = rawInput;
  if ((cacheRead > 0 || cacheWrite > 0) && rawInput >= cacheRead + cacheWrite) {
    freshInput = rawInput - cacheRead - cacheWrite;
  }

  return {
    inputTokens: freshInput,
    cacheWriteTokens: cacheWrite,
    cacheReadTokens: cacheRead,
    outputTokens,
    reasoningTokens,
    totalTokens: freshInput + cacheWrite + cacheRead + outputTokens,
  };
}

function parseMcpToolName(name: string): { mcpServer?: string; mcpTool?: string } {
  if (!name.startsWith("mcp__")) return {};
  const rest = name.slice(5);
  const sep = rest.indexOf("__");
  if (sep === -1) return { mcpServer: rest, mcpTool: rest };
  return {
    mcpServer: rest.slice(0, sep),
    mcpTool: rest.slice(sep + 2),
  };
}

export function scanClaudeAdapter(options: {
  homeDir: string;
  sinceMs: number;
  projectFilter?: string;
}): AdapterResult {
  const { homeDir, sinceMs, projectFilter } = options;
  const dataDir = path.join(homeDir, ".claude");
  const claudeJsonPath = path.join(homeDir, ".claude.json");
  const available = fs.existsSync(dataDir) || fs.existsSync(claudeJsonPath);

  const warnings: string[] = [];
  const contextFiles: ContextFileRecord[] = [];
  const mcpConfigs: McpServerConfig[] = [];
  const extraSkillUsage: Record<string, { count: number; lastUsedAt?: number }> = {};

  if (!available) {
    return {
      agent: "claude",
      available: false,
      dataDir,
      sessions: [],
      mcpConfigs,
      contextFiles,
      extraSkillUsage,
      warnings,
    };
  }

  // 1. Context files
  const candidateContextPaths = [
    path.join(dataDir, "CLAUDE.md"),
    path.join(dataDir, "AGENTS.md"),
  ];
  if (projectFilter) {
    candidateContextPaths.push(
      path.join(projectFilter, "CLAUDE.md"),
      path.join(projectFilter, "AGENTS.md")
    );
  }
  for (const p of candidateContextPaths) {
    const content = safeReadText(p);
    if (content && content.trim()) {
      contextFiles.push({
        agent: "claude",
        path: p,
        bytes: Buffer.byteLength(content, "utf8"),
        tokensEstimate: estimateTokens(content),
      });
    }
  }

  // 2. Config & MCPs from ~/.claude.json, ~/.claude/settings.json, and <project>/.mcp.json
  const claudeJson = safeReadJson<Record<string, unknown>>(claudeJsonPath);
  if (claudeJson) {
    const globalMcps = claudeJson.mcpServers as Record<string, unknown> | undefined;
    if (globalMcps && typeof globalMcps === "object") {
      for (const [name, entry] of Object.entries(globalMcps)) {
        mcpConfigs.push({
          name,
          agent: "claude",
          scope: "global",
          configPath: claudeJsonPath,
          transport: extractMcpTransport(entry),
        });
      }
    }

    const projects = claudeJson.projects as Record<string, Record<string, unknown>> | undefined;
    if (projects && typeof projects === "object") {
      for (const [projPath, projObj] of Object.entries(projects)) {
        if (projectFilter && !isWithinPath(projPath, projectFilter)) continue;
        const projMcps = projObj?.mcpServers as Record<string, unknown> | undefined;
        if (projMcps && typeof projMcps === "object") {
          for (const [name, entry] of Object.entries(projMcps)) {
            mcpConfigs.push({
              name,
              agent: "claude",
              scope: "project",
              projectPath: projPath,
              configPath: claudeJsonPath,
              transport: extractMcpTransport(entry),
            });
          }
        }
      }
    }

    const skillUsage = claudeJson.skillUsage as
      | Record<string, { usageCount?: number; lastUsedAt?: number }>
      | undefined;
    if (skillUsage && typeof skillUsage === "object") {
      for (const [name, info] of Object.entries(skillUsage)) {
        if (info && typeof info.usageCount === "number") {
          extraSkillUsage[name] = {
            count: info.usageCount,
            lastUsedAt: info.lastUsedAt,
          };
        }
      }
    }
  }

  const settingsJsonPath = path.join(dataDir, "settings.json");
  const settingsJson = safeReadJson<Record<string, unknown>>(settingsJsonPath);
  if (settingsJson) {
    const settingsMcps = settingsJson.mcpServers as Record<string, unknown> | undefined;
    if (settingsMcps && typeof settingsMcps === "object") {
      for (const [name, entry] of Object.entries(settingsMcps)) {
        if (!mcpConfigs.some((m) => m.name === name && m.scope === "global")) {
          mcpConfigs.push({
            name,
            agent: "claude",
            scope: "global",
            configPath: settingsJsonPath,
            transport: extractMcpTransport(entry),
          });
        }
      }
    }
  }

  if (projectFilter) {
    const projMcpJsonPath = path.join(projectFilter, ".mcp.json");
    const projMcpJson = safeReadJson<Record<string, unknown>>(projMcpJsonPath);
    const projMcps = projMcpJson?.mcpServers as Record<string, unknown> | undefined;
    if (projMcps && typeof projMcps === "object") {
      for (const [name, entry] of Object.entries(projMcps)) {
        if (!mcpConfigs.some((m) => m.name === name && m.projectPath === projectFilter)) {
          mcpConfigs.push({
            name,
            agent: "claude",
            scope: "project",
            projectPath: projectFilter,
            configPath: projMcpJsonPath,
            transport: extractMcpTransport(entry),
          });
        }
      }
    }
  }

  // 3. Session logs in ~/.claude/projects/**/*.jsonl
  const projectsDir = path.join(dataDir, "projects");
  const jsonlFiles = walkFiles(projectsDir, (f) => f.endsWith(".jsonl"), 4);
  const sessions: SessionRecord[] = [];
  // Sub-agent logs (<session>/subagents/agent-*.jsonl) reuse the parent's sessionId; they are folded into the parent below.
  const subagentSessions: SessionRecord[] = [];
  const discoveredDynamicMcps = new Set<string>();

  for (const filePath of jsonlFiles) {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      continue;
    }
    if (mtimeMs < sinceMs) continue;

    let sessionId = path.basename(filePath, ".jsonl");
    let projectPath: string | undefined;
    let title: string | undefined;
    let startedAt = Number.MAX_SAFE_INTEGER;
    let updatedAt = 0;
    let compactionCount = 0;
    const modelCounts = new Map<string, number>();
    const effortCounts = new Map<string, number>();

    // Deduplicate streaming assistant messages by message.id
    const assistantMessages = new Map<
      string,
      {
        timestamp: number;
        model?: string;
        effort?: string;
        usage: TokenUsage;
      }
    >();
    const seenToolUseIds = new Set<string>();
    const toolUseById = new Map<string, ToolCallRecord>();
    const toolCallsInOrder: ToolCallRecord[] = [];
    const userPrompts: UserPromptRecord[] = [];
    const triggeredSkills = new Set<string>();

    const { errorLines } = parseJsonl<ClaudeJsonlEntry>(filePath, (entry) => {
      if (entry.sessionId) sessionId = entry.sessionId;
      if (entry.cwd && !projectPath) projectPath = entry.cwd;
      if (entry.type === "custom-title" && (entry.customTitle || entry.title)) {
        title = entry.customTitle || entry.title;
      }

      const ts = normalizeTimestamp(entry.timestamp);
      if (ts > 0) {
        if (ts < startedAt) startedAt = ts;
        if (ts > updatedAt) updatedAt = ts;
      }

      if (entry.type === "system" && entry.subtype === "compact_boundary") {
        compactionCount++;
      }

      if (entry.type === "assistant" && entry.message) {
        const msgId = entry.message.id || entry.uuid || `line-${assistantMessages.size}`;
        const model = entry.message.model;
        const effort = entry.effort;
        // Claude Code writes "<synthetic>" for locally generated placeholder replies.
        if (model && model !== "<synthetic>") {
          modelCounts.set(model, (modelCounts.get(model) ?? 0) + 1);
        }
        if (effort) effortCounts.set(effort, (effortCounts.get(effort) ?? 0) + 1);

        const usage = normalizeClaudeUsage(entry.message.usage);
        const prev = assistantMessages.get(msgId);
        if (
          !prev ||
          usage.outputTokens >= prev.usage.outputTokens ||
          usage.totalTokens >= prev.usage.totalTokens
        ) {
          assistantMessages.set(msgId, {
            timestamp: ts || prev?.timestamp || 0,
            model: (model !== "<synthetic>" ? model : undefined) || prev?.model,
            effort: effort || prev?.effort,
            usage,
          });
        }

        if (Array.isArray(entry.message.content)) {
          for (const block of entry.message.content) {
            if (block.type !== "tool_use" || !block.name) continue;
            const callId = block.id || `${msgId}:${block.name}:${toolCallsInOrder.length}`;
            if (seenToolUseIds.has(callId)) continue;
            seenToolUseIds.add(callId);

            const { mcpServer, mcpTool } = parseMcpToolName(block.name);

            const input = block.input ?? {};
            let commandPrefix: string | undefined;
            let targetPath: string | undefined;

            if (block.name === "Bash" && typeof input.command === "string") {
              commandPrefix = extractCommandPrefix(input.command);
              const skillMatch = input.command.match(/([^/\s"']+)\/SKILL\.md/i);
              if (skillMatch) triggeredSkills.add(skillMatch[1]);
            }
            if (
              (block.name === "Read" ||
                block.name === "Edit" ||
                block.name === "Write" ||
                block.name === "MultiEdit") &&
              typeof input.file_path === "string"
            ) {
              targetPath = input.file_path;
              const skillMatch = targetPath.match(/([^/]+)\/SKILL\.md$/i);
              if (skillMatch) triggeredSkills.add(skillMatch[1]);
            }
            if (block.name === "Skill") {
              const sName =
                (typeof input.skill === "string" && input.skill) ||
                (typeof input.name === "string" && input.name);
              if (sName) triggeredSkills.add(sName.trim());
            }

            const rec: ToolCallRecord = {
              name: block.name,
              mcpServer,
              mcpTool,
              outputChars: 0,
              isError: false,
              commandPrefix,
              targetPath,
            };
            toolUseById.set(callId, rec);
            toolCallsInOrder.push(rec);
          }
        }
      }

      if (entry.type === "user" && entry.message && !entry.isCompactSummary) {
        const content = entry.message.content;
        const typedByUser = !entry.isSidechain && !entry.isMeta;
        if (typeof content === "string") {
          for (const cmd of extractSlashCommandNames(content)) triggeredSkills.add(cmd);
          const text = stripPromptWrappers(content);
          if (typedByUser && !isInjectedPrompt(text)) {
            userPrompts.push({
              timestamp: ts,
              text,
              charCount: text.length,
              sessionId,
              agent: "claude",
            });
            const slashMatch = content.trim().match(/^\/([a-zA-Z0-9_-]+)/);
            if (slashMatch) triggeredSkills.add(slashMatch[1]);
          }
        } else if (Array.isArray(content)) {
          for (const block of content) {
            if (block.type === "tool_result" && block.tool_use_id) {
              const rec = toolUseById.get(block.tool_use_id);
              if (rec) {
                rec.outputChars += measureToolOutputChars(block.content);
                if (block.is_error) rec.isError = true;
              }
            } else if (block.type === "text" && typeof block.text === "string") {
              for (const cmd of extractSlashCommandNames(block.text)) triggeredSkills.add(cmd);
              const text = stripPromptWrappers(block.text);
              if (typedByUser && !isInjectedPrompt(text)) {
                userPrompts.push({
                  timestamp: ts,
                  text,
                  charCount: text.length,
                  sessionId,
                  agent: "claude",
                });
              }
            }
          }
        }
      }
    });

    if (errorLines > 5) {
      warnings.push(`Claude log ${path.basename(filePath)} had ${errorLines} unparseable lines`);
    }

    const finalUpdatedAt = updatedAt || mtimeMs;
    if (finalUpdatedAt < sinceMs) continue;
    if (projectFilter && projectPath && !isWithinPath(projectPath, projectFilter)) continue;

    if (assistantMessages.size === 0 && userPrompts.length === 0) continue;

    for (const tc of toolCallsInOrder) {
      if (tc.mcpServer) discoveredDynamicMcps.add(tc.mcpServer);
    }

    const totalUsage = emptyUsage();
    const turns: TurnRecord[] = [];
    for (const msg of assistantMessages.values()) {
      addUsage(totalUsage, msg.usage);
      turns.push({
        timestamp: msg.timestamp,
        model: msg.model,
        effort: msg.effort,
        usage: msg.usage,
        toolCalls: [],
      });
    }

    const primaryModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const effort = [...effortCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

    const target = filePath.includes(`${path.sep}subagents${path.sep}`) ? subagentSessions : sessions;
    target.push({
      id: sessionId,
      agent: "claude",
      projectPath,
      title: title || userPrompts[0]?.text.slice(0, 60) || sessionId,
      startedAt: startedAt === Number.MAX_SAFE_INTEGER ? finalUpdatedAt : startedAt,
      updatedAt: finalUpdatedAt,
      primaryModel,
      effort,
      usage: totalUsage,
      turnCount: turns.length || userPrompts.length,
      compactionCount,
      turns,
      userPrompts,
      toolCalls: toolCallsInOrder,
      triggeredSkills: [...triggeredSkills],
      source: "jsonl",
      hasCacheTelemetry: true,
    });
  }

  foldSubagentSessions(sessions, subagentSessions);

  for (const serverName of discoveredDynamicMcps) {
    if (!mcpConfigs.some((m) => m.name === serverName)) {
      mcpConfigs.push({
        name: serverName,
        agent: "claude",
        scope: "dynamic",
      });
    }
  }

  return {
    agent: "claude",
    available,
    dataDir,
    sessions,
    mcpConfigs,
    contextFiles,
    extraSkillUsage,
    warnings,
  };
}

/** Merges sub-agent logs into the session that spawned them so spend is counted once per conversation. */
function foldSubagentSessions(sessions: SessionRecord[], subagents: SessionRecord[]): void {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const sub of subagents) {
    const parent = byId.get(sub.id);
    if (!parent) {
      sessions.push(sub);
      byId.set(sub.id, sub);
      continue;
    }
    addUsage(parent.usage, sub.usage);
    parent.turns.push(...sub.turns);
    parent.turnCount += sub.turns.length;
    parent.compactionCount += sub.compactionCount;
    parent.toolCalls.push(...sub.toolCalls);
    parent.userPrompts.push(...sub.userPrompts);
    parent.triggeredSkills = [...new Set([...parent.triggeredSkills, ...sub.triggeredSkills])];
    parent.startedAt = Math.min(parent.startedAt, sub.startedAt);
    parent.updatedAt = Math.max(parent.updatedAt, sub.updatedAt);
    parent.primaryModel ??= sub.primaryModel;
    parent.effort ??= sub.effort;
  }
}
