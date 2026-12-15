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
  normalizeTimestamp,
  parseJsonl,
  safeReadText,
  walkFiles,
} from "../utils/fs.js";
import { openReadOnlySqlite } from "../utils/sqlite.js";
import { addUsage, emptyUsage, estimateBytesTokens, estimateTokens } from "../utils/tokens.js";
import { parseToml } from "../utils/toml.js";

interface CodexTokenPayload {
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_input_tokens?: number;
  output_tokens?: number;
  reasoning_output_tokens?: number;
  total_tokens?: number;
}

interface CodexJsonlLine {
  timestamp?: unknown;
  type?: string;
  payload?: Record<string, unknown>;
}

function normalizeCodexUsage(raw: CodexTokenPayload | undefined): TokenUsage {
  if (!raw) return emptyUsage();
  const rawInput = raw.input_tokens ?? 0;
  const cacheRead = raw.cached_input_tokens ?? 0;
  const cacheWrite = raw.cache_write_input_tokens ?? 0;
  const outputTokens = raw.output_tokens ?? 0;
  const reasoningTokens = raw.reasoning_output_tokens ?? 0;

  // In OpenAI/Codex telemetry, input_tokens includes cached_input_tokens
  const freshInput = Math.max(0, rawInput - cacheRead);
  const totalTokens =
    raw.total_tokens && raw.total_tokens > 0
      ? raw.total_tokens
      : freshInput + cacheRead + cacheWrite + outputTokens;

  return {
    inputTokens: freshInput,
    cacheWriteTokens: cacheWrite,
    cacheReadTokens: cacheRead,
    outputTokens,
    reasoningTokens,
    totalTokens,
  };
}

function extractSkillMentionsFromText(text: string, out: Set<string>): void {
  const skillPathRe = /([^/\s"']+)\/SKILL\.md/gi;
  let m: RegExpExecArray | null;
  while ((m = skillPathRe.exec(text)) !== null) {
    out.add(m[1]);
  }
  const slashRe = /(?:^|\s)[/$]([a-zA-Z0-9_-]{2,40})\b/g;
  while ((m = slashRe.exec(text)) !== null) {
    const candidate = m[1];
    if (!["usr", "bin", "tmp", "var", "etc", "Users", "dev"].includes(candidate)) {
      out.add(candidate);
    }
  }
}

function isCodexSystemInjectedPrompt(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (
    t.startsWith("# AGENTS.md instructions") ||
    t.startsWith("<environment_context>") ||
    t.startsWith("<permissions instructions>") ||
    t.startsWith("<collaboration_mode>") ||
    t.startsWith("The following is the Codex agent history added") ||
    t.startsWith("<task-notification>") ||
    t.startsWith("This session is being continued from a previous conversation") ||
    t.startsWith(">>> TRANSCRIPT DELTA START") ||
    t.startsWith("<send_user_message_question_reply>") ||
    t.startsWith("# Files mentioned by the user:")
  ) {
    return true;
  }
  return false;
}

export async function scanCodexAdapter(options: {
  homeDir: string;
  sinceMs: number;
  projectFilter?: string;
}): Promise<AdapterResult> {
  const { homeDir, sinceMs, projectFilter } = options;
  const dataDir = path.join(homeDir, ".codex");
  const available = fs.existsSync(dataDir);

  const warnings: string[] = [];
  const contextFiles: ContextFileRecord[] = [];
  const mcpConfigs: McpServerConfig[] = [];
  const extraSkillUsage: Record<string, { count: number; lastUsedAt?: number }> = {};

  if (!available) {
    return {
      agent: "codex",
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
  const contextCandidates = [
    path.join(dataDir, "AGENTS.md"),
    path.join(dataDir, "hooks.json"),
  ];
  const rulesDir = path.join(dataDir, "rules");
  if (fs.existsSync(rulesDir)) {
    for (const f of walkFiles(rulesDir, (p) => p.endsWith(".md") || p.endsWith(".rules"), 2)) {
      contextCandidates.push(f);
    }
  }
  if (projectFilter) {
    contextCandidates.push(path.join(projectFilter, "AGENTS.md"));
  }
  for (const p of contextCandidates) {
    const content = safeReadText(p);
    if (content && content.trim()) {
      contextFiles.push({
        agent: "codex",
        path: p,
        bytes: Buffer.byteLength(content, "utf8"),
        tokensEstimate: estimateTokens(content),
      });
    }
  }

  // 2. Parse config.toml
  const configTomlPath = path.join(dataDir, "config.toml");
  const configText = safeReadText(configTomlPath);
  if (configText) {
    const parsed = parseToml(configText);
    const mcpServers = parsed.mcp_servers as Record<string, unknown> | undefined;
    if (mcpServers && typeof mcpServers === "object") {
      for (const [name, entry] of Object.entries(mcpServers)) {
        mcpConfigs.push({
          name,
          agent: "codex",
          scope: "global",
          configPath: configTomlPath,
          transport: extractMcpTransport(entry),
        });
      }
    }
    const plugins = parsed.plugins as Record<string, Record<string, unknown>> | undefined;
    if (plugins && typeof plugins === "object") {
      for (const [pluginName, cfg] of Object.entries(plugins)) {
        if (cfg && cfg.enabled !== false) {
          mcpConfigs.push({
            name: pluginName.split("@")[0] ?? pluginName,
            agent: "codex",
            scope: "plugin",
            configPath: configTomlPath,
          });
        }
      }
    }
  }

  // 3. JSONL rollouts in sessions/ and archived_sessions/
  const rolloutFiles = [
    ...walkFiles(path.join(dataDir, "sessions"), (p) => p.endsWith(".jsonl"), 5),
    ...walkFiles(path.join(dataDir, "archived_sessions"), (p) => p.endsWith(".jsonl"), 5),
  ];

  const sessionsById = new Map<string, SessionRecord>();

  for (const filePath of rolloutFiles) {
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(filePath).mtimeMs;
    } catch {
      continue;
    }
    if (mtimeMs < sinceMs) continue;

    let sessionId = path.basename(filePath, ".jsonl");
    let projectPath: string | undefined;
    let startedAt = Number.MAX_SAFE_INTEGER;
    let updatedAt = 0;
    let currentModel: string | undefined;
    let currentEffort: string | undefined;
    let compactionCount = 0;
    let lastTotalTokensSeen = -1;
    let sawTokenUsageRecord = false;

    const modelCounts = new Map<string, number>();
    const effortCounts = new Map<string, number>();
    const turns: TurnRecord[] = [];
    const totalUsage = emptyUsage();
    const userPrompts: UserPromptRecord[] = [];
    const toolCallByCallId = new Map<string, ToolCallRecord>();
    const toolCalls: ToolCallRecord[] = [];
    const triggeredSkills = new Set<string>();

    parseJsonl<CodexJsonlLine>(filePath, (line) => {
      const ts = normalizeTimestamp(line.timestamp);
      if (ts > 0) {
        if (ts < startedAt) startedAt = ts;
        if (ts > updatedAt) updatedAt = ts;
      }

      const payload = line.payload ?? {};
      if (line.type === "session_meta") {
        const metaId = (payload.id as string) || (payload.session_id as string);
        if (metaId) sessionId = metaId;
        if (typeof payload.cwd === "string") projectPath = payload.cwd;
      } else if (line.type === "turn_context") {
        if (typeof payload.model === "string") {
          currentModel = payload.model;
          modelCounts.set(currentModel, (modelCounts.get(currentModel) ?? 0) + 1);
        }
        if (typeof payload.effort === "string") {
          currentEffort = payload.effort;
          effortCounts.set(currentEffort, (effortCounts.get(currentEffort) ?? 0) + 1);
        }
      } else if (line.type === "compacted") {
        compactionCount++;
      } else if (line.type === "token_usage_record") {
        sawTokenUsageRecord = true;
        const usage = normalizeCodexUsage(payload.usage as CodexTokenPayload | undefined);
        if (usage.totalTokens > 0) {
          addUsage(totalUsage, usage);
          turns.push({
            timestamp: ts,
            model: currentModel,
            effort: currentEffort,
            usage,
            toolCalls: [],
          });
        }
      } else if (line.type === "event_msg" && payload.type === "token_count" && !sawTokenUsageRecord) {
        const info = payload.info as Record<string, unknown> | undefined;
        const totalObj = info?.total_token_usage as CodexTokenPayload | undefined;
        const lastObj = info?.last_token_usage as CodexTokenPayload | undefined;
        const cumTotal = totalObj?.total_tokens ?? -1;
        if (lastObj && cumTotal !== lastTotalTokensSeen) {
          lastTotalTokensSeen = cumTotal;
          const usage = normalizeCodexUsage(lastObj);
          if (usage.totalTokens > 0) {
            addUsage(totalUsage, usage);
            turns.push({
              timestamp: ts,
              model: currentModel,
              effort: currentEffort,
              usage,
              toolCalls: [],
            });
          }
        }
      } else if (line.type === "response_item") {
        const pType = payload.type;
        if (pType === "function_call" || pType === "custom_tool_call") {
          const name = String(payload.name ?? pType);
          const callId = String(payload.call_id ?? `${name}:${toolCalls.length}`);
          const rawInput =
            typeof payload.input === "string"
              ? payload.input
              : typeof payload.arguments === "string"
                ? payload.arguments
                : JSON.stringify(payload.input ?? payload.arguments ?? "");

          let commandPrefix: string | undefined;
          if (name === "exec" || name === "shell" || name === "exec_command") {
            let cmdStr = rawInput;
            try {
              const parsedInput = JSON.parse(rawInput) as Record<string, unknown>;
              if (typeof parsedInput.command === "string") cmdStr = parsedInput.command;
              else if (typeof parsedInput.cmd === "string") cmdStr = parsedInput.cmd;
            } catch {
              // rawInput itself is command
            }
            commandPrefix = extractCommandPrefix(cmdStr);
            extractSkillMentionsFromText(cmdStr, triggeredSkills);
          }

          const rec: ToolCallRecord = {
            name,
            outputChars: 0,
            isError: false,
            commandPrefix,
          };
          toolCallByCallId.set(callId, rec);
          toolCalls.push(rec);
        } else if (
          (pType === "function_call_output" || pType === "custom_tool_call_output") &&
          payload.call_id
        ) {
          const rec = toolCallByCallId.get(String(payload.call_id));
          if (rec) {
            const outStr =
              typeof payload.output === "string"
                ? payload.output
                : JSON.stringify(payload.output ?? "");
            rec.outputChars += outStr.length;
            if (outStr.includes('"exit_code":1') || outStr.startsWith("Exit code: 1")) {
              rec.isError = true;
            }
          }
        } else if (pType === "message" && payload.role === "user") {
          const contentArr = Array.isArray(payload.content)
            ? (payload.content as Array<Record<string, unknown>>)
            : [];
          const textParts = contentArr
            .map((c) => (typeof c.text === "string" ? c.text : ""))
            .filter((t) => t && !isCodexSystemInjectedPrompt(t));
          const combined = textParts.join("\n").trim();
          if (combined) {
            userPrompts.push({
              timestamp: ts,
              text: combined,
              charCount: combined.length,
              sessionId,
              agent: "codex",
            });
            extractSkillMentionsFromText(combined, triggeredSkills);
          }
        }
      }
    });

    const finalUpdatedAt = updatedAt || mtimeMs;
    if (finalUpdatedAt < sinceMs) continue;
    if (projectFilter && projectPath && !projectPath.startsWith(projectFilter)) continue;

    const primaryModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? currentModel;
    const effort = [...effortCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? currentEffort;

    sessionsById.set(sessionId, {
      id: sessionId,
      agent: "codex",
      projectPath,
      title: userPrompts[0]?.text.slice(0, 60) || sessionId,
      startedAt: startedAt === Number.MAX_SAFE_INTEGER ? finalUpdatedAt : startedAt,
      updatedAt: finalUpdatedAt,
      primaryModel,
      effort,
      usage: totalUsage,
      turnCount: turns.length || userPrompts.length,
      compactionCount,
      turns,
      userPrompts,
      toolCalls,
      triggeredSkills: [...triggeredSkills],
      source: "jsonl",
      hasCacheTelemetry: turns.length > 0,
    });
  }

  // 4. SQLite enrichment (state_5.sqlite + thread_history_1.sqlite)
  const statePath = path.join(dataDir, "state_5.sqlite");
  const { db: stateDb, warning: stateWarn } = await openReadOnlySqlite(statePath);
  if (stateWarn) warnings.push(stateWarn);

  const sqliteThreadIds: string[] = [];
  const sqliteThreadMeta = new Map<
    string,
    {
      cwd?: string;
      title?: string;
      model?: string;
      effort?: string;
      tokensUsed: number;
      createdAtMs: number;
      updatedAtMs: number;
    }
  >();

  if (stateDb) {
    try {
      // Dynamic tool schema bytes per namespace (averaged per thread so we don't sum across threads)
      const dynRows = stateDb
        .prepare(
          `SELECT ns, ROUND(AVG(cnt)) as cnt, ROUND(AVG(bytes)) as bytes
           FROM (
             SELECT thread_id, COALESCE(namespace, 'dynamic') as ns, COUNT(*) as cnt,
                    SUM(LENGTH(COALESCE(description, '')) + LENGTH(COALESCE(input_schema, ''))) as bytes
             FROM thread_dynamic_tools
             GROUP BY thread_id, COALESCE(namespace, 'dynamic')
           )
           GROUP BY ns`
        )
        .all();
      for (const row of dynRows) {
        const ns = String(row.ns ?? "dynamic");
        const bytes = Number(row.bytes ?? 0);
        const cnt = Number(row.cnt ?? 0);
        mcpConfigs.push({
          name: ns === "codex_app" ? "codex_app_tools" : ns,
          agent: "codex",
          scope: "dynamic",
          toolCount: cnt,
          schemaBytes: bytes,
          schemaTokensEstimate: estimateBytesTokens(bytes),
          configPath: statePath,
          probeStatus: "disk-cache",
        });
      }

      const threads = stateDb
        .prepare(
          `SELECT id, cwd, title, first_user_message, model, reasoning_effort,
                  tokens_used, created_at, updated_at, created_at_ms, updated_at_ms
           FROM threads
           WHERE COALESCE(updated_at_ms, updated_at * 1000) >= ?`
        )
        .all(sinceMs);

      for (const t of threads) {
        const id = String(t.id);
        const cwd = typeof t.cwd === "string" ? t.cwd : undefined;
        if (projectFilter && cwd && !cwd.startsWith(projectFilter)) continue;

        const createdAtMs = normalizeTimestamp(t.created_at_ms ?? t.created_at);
        const updatedAtMs = normalizeTimestamp(t.updated_at_ms ?? t.updated_at);
        sqliteThreadIds.push(id);
        sqliteThreadMeta.set(id, {
          cwd,
          title:
            (typeof t.title === "string" && t.title) ||
            (typeof t.first_user_message === "string" && t.first_user_message) ||
            undefined,
          model: typeof t.model === "string" ? t.model : undefined,
          effort: typeof t.reasoning_effort === "string" ? t.reasoning_effort : undefined,
          tokensUsed: Number(t.tokens_used ?? 0),
          createdAtMs,
          updatedAtMs,
        });
      }
    } catch (err) {
      warnings.push(
        `Failed querying Codex state_5.sqlite: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      stateDb.close();
    }
  }

  // Query thread_history_1.sqlite only for threads in time window
  const histPath = path.join(dataDir, "thread_history_1.sqlite");
  if (sqliteThreadIds.length > 0 && fs.existsSync(histPath)) {
    const { db: histDb, warning: histWarn } = await openReadOnlySqlite(histPath);
    if (histWarn) warnings.push(histWarn);
    if (histDb) {
      try {
        const itemsByThread = new Map<
          string,
          {
            toolCalls: ToolCallRecord[];
            userPrompts: UserPromptRecord[];
            triggeredSkills: Set<string>;
            turnCount: number;
            compactionCount: number;
          }
        >();

        // Chunk IN (...) clauses to stay well below SQLite param limit
        for (let i = 0; i < sqliteThreadIds.length; i += 150) {
          const chunk = sqliteThreadIds.slice(i, i + 150);
          const placeholders = chunk.map(() => "?").join(",");
          const rows = histDb
            .prepare(
              `SELECT thread_id, item_type, item_json, created_at_ms
               FROM thread_items
               WHERE thread_id IN (${placeholders})
                 AND item_type IN ('commandExecution','mcpToolCall','fileChange','userMessage','contextCompaction','agentMessage')`
            )
            .all(...chunk);

          for (const r of rows) {
            const tid = String(r.thread_id);
            let bucket = itemsByThread.get(tid);
            if (!bucket) {
              bucket = {
                toolCalls: [],
                userPrompts: [],
                triggeredSkills: new Set(),
                turnCount: 0,
                compactionCount: 0,
              };
              itemsByThread.set(tid, bucket);
            }

            const itemType = String(r.item_type);
            let itemObj: Record<string, unknown> = {};
            try {
              itemObj = JSON.parse(String(r.item_json ?? "{}")) as Record<string, unknown>;
            } catch {
              continue;
            }

            if (itemType === "agentMessage") {
              bucket.turnCount++;
            } else if (itemType === "contextCompaction") {
              bucket.compactionCount++;
            } else if (itemType === "commandExecution") {
              const cmd = typeof itemObj.command === "string" ? itemObj.command : "";
              const out = typeof itemObj.aggregatedOutput === "string" ? itemObj.aggregatedOutput : "";
              const exitCode = Number(itemObj.exitCode ?? 0);
              extractSkillMentionsFromText(cmd, bucket.triggeredSkills);
              bucket.toolCalls.push({
                name: "exec",
                outputChars: out.length,
                isError: exitCode !== 0 || itemObj.status === "failed",
                durationMs: typeof itemObj.durationMs === "number" ? itemObj.durationMs : undefined,
                commandPrefix: extractCommandPrefix(cmd),
              });
            } else if (itemType === "mcpToolCall") {
              const server = typeof itemObj.server === "string" ? itemObj.server : "unknown";
              const tool = typeof itemObj.tool === "string" ? itemObj.tool : "unknown";
              const outLen = itemObj.result ? JSON.stringify(itemObj.result).length : 0;
              bucket.toolCalls.push({
                name: `mcp__${server}__${tool}`,
                mcpServer: server,
                mcpTool: tool,
                outputChars: outLen,
                isError: Boolean(itemObj.error) || itemObj.status === "failed",
                durationMs: typeof itemObj.durationMs === "number" ? itemObj.durationMs : undefined,
              });
            } else if (itemType === "fileChange") {
              const changes = Array.isArray(itemObj.changes) ? itemObj.changes : [];
              const firstPath =
                changes[0] && typeof (changes[0] as Record<string, unknown>).path === "string"
                  ? String((changes[0] as Record<string, unknown>).path)
                  : undefined;
              bucket.toolCalls.push({
                name: "Edit",
                outputChars: 0,
                isError: itemObj.status === "failed",
                targetPath: firstPath,
              });
            } else if (itemType === "userMessage") {
              const contentArr = Array.isArray(itemObj.content)
                ? (itemObj.content as Array<Record<string, unknown>>)
                : [];
              const text = contentArr
                .map((c) => (typeof c.text === "string" ? c.text : ""))
                .filter((t) => t && !isCodexSystemInjectedPrompt(t))
                .join("\n")
                .trim();
              if (text) {
                bucket.userPrompts.push({
                  timestamp: normalizeTimestamp(r.created_at_ms),
                  text,
                  charCount: text.length,
                  sessionId: tid,
                  agent: "codex",
                });
                extractSkillMentionsFromText(text, bucket.triggeredSkills);
              }
            }
          }
        }

        // Merge SQLite data into sessionsById without double-counting
        for (const [tid, meta] of sqliteThreadMeta.entries()) {
          const hist = itemsByThread.get(tid);
          const existing = sessionsById.get(tid);
          if (existing) {
            existing.source = "merged";
            if (!existing.projectPath && meta.cwd) existing.projectPath = meta.cwd;
            if (meta.title && existing.title === tid) existing.title = meta.title.slice(0, 80);
            if (!existing.primaryModel && meta.model) existing.primaryModel = meta.model;
            if (!existing.effort && meta.effort) existing.effort = meta.effort;
            if (hist) {
              if (hist.toolCalls.length > existing.toolCalls.length) {
                existing.toolCalls = hist.toolCalls;
              }
              if (hist.userPrompts.length > existing.userPrompts.length) {
                existing.userPrompts = hist.userPrompts;
              }
              for (const s of hist.triggeredSkills) {
                if (!existing.triggeredSkills.includes(s)) existing.triggeredSkills.push(s);
              }
              existing.compactionCount = Math.max(existing.compactionCount, hist.compactionCount);
              if (existing.turnCount === 0 && hist.turnCount > 0) existing.turnCount = hist.turnCount;
            }
          } else {
            const totalTokens = meta.tokensUsed;
            if (totalTokens === 0 && (!hist || hist.userPrompts.length === 0)) continue;
            const turnCount = hist?.turnCount || hist?.userPrompts.length || 1;
            const usage: TokenUsage = {
              inputTokens: totalTokens,
              cacheWriteTokens: 0,
              cacheReadTokens: 0,
              outputTokens: 0,
              reasoningTokens: 0,
              totalTokens,
            };
            sessionsById.set(tid, {
              id: tid,
              agent: "codex",
              projectPath: meta.cwd,
              title: meta.title?.slice(0, 80) || hist?.userPrompts[0]?.text.slice(0, 60) || tid,
              startedAt: meta.createdAtMs || meta.updatedAtMs,
              updatedAt: meta.updatedAtMs,
              primaryModel: meta.model,
              effort: meta.effort,
              usage,
              turnCount,
              compactionCount: hist?.compactionCount ?? 0,
              turns: [],
              userPrompts: hist?.userPrompts ?? [],
              toolCalls: hist?.toolCalls ?? [],
              triggeredSkills: hist ? [...hist.triggeredSkills] : [],
              source: "sqlite",
              hasCacheTelemetry: false,
            });
          }
        }
      } catch (err) {
        warnings.push(
          `Failed querying Codex thread_history_1.sqlite: ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        histDb.close();
      }
    }
  }

  return {
    agent: "codex",
    available,
    dataDir,
    sessions: Array.from(sessionsById.values()),
    mcpConfigs,
    contextFiles,
    extraSkillUsage,
    warnings,
  };
}
