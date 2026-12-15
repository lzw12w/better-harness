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
  normalizeTimestamp,
  parseJsonl,
  safeReadJson,
  safeReadText,
  unquoteJsonString,
} from "../utils/fs.js";
import { addUsage, emptyUsage, estimateBytesTokens, estimateTokens } from "../utils/tokens.js";

interface AntigravityToolCall {
  name?: string;
  args?: Record<string, unknown>;
}

interface AntigravityTranscriptLine {
  step_index?: number;
  type?: string;
  created_at?: unknown;
  content?: unknown;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: AntigravityToolCall[];
}

function inferProjectPath(paths: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const p of paths) {
    if (!p.startsWith("/")) continue;
    // Skip internal .gemini / .agents paths when inferring user workspace
    if (p.includes("/.gemini/") || p.includes("/.agents/") || p.includes("/.claude/")) continue;
    const segs = p.split("/").filter(Boolean);
    if (segs.length >= 3) {
      const root = "/" + segs.slice(0, 3).join("/");
      counts.set(root, (counts.get(root) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function scanAntigravityAdapter(options: {
  homeDir: string;
  sinceMs: number;
  projectFilter?: string;
}): AdapterResult {
  const { homeDir, sinceMs, projectFilter } = options;
  const dataDir = path.join(homeDir, ".gemini");
  const agDir = path.join(dataDir, "antigravity");
  const available = fs.existsSync(agDir) || fs.existsSync(path.join(dataDir, "config"));

  const warnings: string[] = [];
  const contextFiles: ContextFileRecord[] = [];
  const mcpConfigs: McpServerConfig[] = [];
  const extraSkillUsage: Record<string, { count: number; lastUsedAt?: number }> = {};

  if (!available) {
    return {
      agent: "antigravity",
      available: false,
      dataDir,
      sessions: [],
      mcpConfigs,
      contextFiles,
      extraSkillUsage,
      warnings,
    };
  }

  // 1. Context files (optional GEMINI.md / AGENTS.md)
  const ctxCandidates = [
    path.join(dataDir, "GEMINI.md"),
    path.join(agDir, "GEMINI.md"),
  ];
  if (projectFilter) {
    ctxCandidates.push(
      path.join(projectFilter, "GEMINI.md"),
      path.join(projectFilter, "AGENTS.md")
    );
  }
  for (const p of ctxCandidates) {
    const content = safeReadText(p);
    if (content && content.trim()) {
      contextFiles.push({
        agent: "antigravity",
        path: p,
        bytes: Buffer.byteLength(content, "utf8"),
        tokensEstimate: estimateTokens(content),
      });
    }
  }

  // 2. MCP configs: ~/.gemini/config/mcp_config.json + ~/.gemini/antigravity/mcp/<server>/*.json
  const mcpConfigPath = path.join(dataDir, "config", "mcp_config.json");
  const mcpJson = safeReadJson<Record<string, unknown>>(mcpConfigPath);
  if (mcpJson) {
    const servers = (mcpJson.mcpServers as Record<string, unknown>) ?? mcpJson;
    if (servers && typeof servers === "object") {
      for (const [name, entry] of Object.entries(servers)) {
        if (name === "mcpServers") continue;
        mcpConfigs.push({
          name,
          agent: "antigravity",
          scope: "global",
          configPath: mcpConfigPath,
          transport: extractMcpTransport(entry),
        });
      }
    }
  }

  const mcpCacheDir = path.join(agDir, "mcp");
  if (fs.existsSync(mcpCacheDir)) {
    try {
      for (const entry of fs.readdirSync(mcpCacheDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const serverDir = path.join(mcpCacheDir, entry.name);
        const files = fs
          .readdirSync(serverDir)
          .filter((f) => f.endsWith(".json"));
        let schemaBytes = 0;
        for (const f of files) {
          try {
            schemaBytes += fs.statSync(path.join(serverDir, f)).size;
          } catch {
            // ignore
          }
        }
        const existing = mcpConfigs.find((m) => m.name === entry.name);
        if (existing) {
          existing.toolCount = files.length;
          existing.schemaBytes = schemaBytes;
          existing.schemaTokensEstimate = estimateBytesTokens(schemaBytes);
          existing.probeStatus = "disk-cache";
        } else {
          mcpConfigs.push({
            name: entry.name,
            agent: "antigravity",
            scope: "plugin",
            toolCount: files.length,
            schemaBytes,
            schemaTokensEstimate: estimateBytesTokens(schemaBytes),
            configPath: serverDir,
            probeStatus: "disk-cache",
          });
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Brain transcripts
  const brainDir = path.join(agDir, "brain");
  const sessions: SessionRecord[] = [];

  if (fs.existsSync(brainDir)) {
    let convDirs: fs.Dirent[];
    try {
      convDirs = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      convDirs = [];
    }

    for (const conv of convDirs) {
      if (!conv.isDirectory() || conv.name.startsWith(".")) continue;
      const transcriptPath = path.join(
        brainDir,
        conv.name,
        ".system_generated",
        "logs",
        "transcript.jsonl"
      );
      if (!fs.existsSync(transcriptPath)) continue;

      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(transcriptPath).mtimeMs;
      } catch {
        continue;
      }
      if (mtimeMs < sinceMs) continue;

      let startedAt = Number.MAX_SAFE_INTEGER;
      let updatedAt = 0;
      const modelCounts = new Map<string, number>();
      const turns: TurnRecord[] = [];
      const totalUsage = emptyUsage();
      const userPrompts: UserPromptRecord[] = [];
      const toolCalls: ToolCallRecord[] = [];
      const triggeredSkills = new Set<string>();
      const touchedPaths: string[] = [];
      let pendingToolCalls: ToolCallRecord[] = [];

      const { errorLines } = parseJsonl<AntigravityTranscriptLine>(transcriptPath, (line) => {
        const ts = normalizeTimestamp(line.created_at);
        if (ts > 0) {
          if (ts < startedAt) startedAt = ts;
          if (ts > updatedAt) updatedAt = ts;
        }

        if (line.type === "USER_INPUT") {
          pendingToolCalls = [];
          const rawText = typeof line.content === "string" ? line.content.trim() : "";
          const reqMatch = rawText.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
          const text = (reqMatch ? reqMatch[1] : rawText).trim();
          if (text) {
            userPrompts.push({
              timestamp: ts,
              text,
              charCount: text.length,
              sessionId: conv.name,
              agent: "antigravity",
            });
            const slashMatch = text.match(/^\/([a-zA-Z0-9_-]+)/);
            if (slashMatch) triggeredSkills.add(slashMatch[1]);
          }
        } else if (line.type === "PLANNER_RESPONSE") {
          const freshInput = line.input_tokens ?? 0;
          const cacheRead = line.cache_read_tokens ?? 0;
          const outputTokens = line.output_tokens ?? 0;
          const usage: TokenUsage = {
            inputTokens: freshInput,
            cacheWriteTokens: 0,
            cacheReadTokens: cacheRead,
            outputTokens,
            reasoningTokens: 0,
            totalTokens: freshInput + cacheRead + outputTokens,
          };
          addUsage(totalUsage, usage);
          if (line.model) {
            modelCounts.set(line.model, (modelCounts.get(line.model) ?? 0) + 1);
          }

          const turnTools: ToolCallRecord[] = [];
          for (const tc of line.tool_calls ?? []) {
            if (!tc.name) continue;
            const args = tc.args ?? {};
            let mcpServer: string | undefined;
            let mcpTool: string | undefined;
            let commandPrefix: string | undefined;
            let targetPath: string | undefined;

            if (tc.name === "call_mcp_tool") {
              mcpServer = unquoteJsonString(args.ServerName);
              mcpTool = unquoteJsonString(args.ToolName);
            } else if (tc.name === "run_command") {
              const cmd = unquoteJsonString(args.CommandLine);
              commandPrefix = extractCommandPrefix(cmd);
              const skillMatch = cmd.match(/([^/\s"']+)\/SKILL\.md/i);
              if (skillMatch) triggeredSkills.add(skillMatch[1]);
            } else if (
              tc.name === "read_file" ||
              tc.name === "edit_file" ||
              tc.name === "write_file" ||
              tc.name === "view_file"
            ) {
              targetPath = unquoteJsonString(args.Path ?? args.TargetFile);
              if (targetPath) {
                touchedPaths.push(targetPath);
                const skillMatch = targetPath.match(/([^/]+)\/SKILL\.md$/i);
                if (skillMatch) triggeredSkills.add(skillMatch[1]);
              }
            }

            const rec: ToolCallRecord = {
              name: mcpServer && mcpTool ? `mcp__${mcpServer}__${mcpTool}` : tc.name,
              mcpServer,
              mcpTool,
              outputChars: 0,
              isError: false,
              commandPrefix,
              targetPath,
            };
            turnTools.push(rec);
            toolCalls.push(rec);
          }
          pendingToolCalls = turnTools;
          turns.push({
            timestamp: ts,
            model: line.model,
            usage,
            toolCalls: turnTools,
          });
        } else if (line.type === "GENERIC" && pendingToolCalls.length > 0) {
          const contentStr = typeof line.content === "string" ? line.content : JSON.stringify(line.content ?? "");
          const target = pendingToolCalls.shift();
          if (target) {
            target.outputChars += contentStr.length;
            if (contentStr.includes("Command exited with code 1") || contentStr.startsWith("Error:")) {
              target.isError = true;
            }
          }
        }
      });

      if (errorLines > 5) {
        warnings.push(`Antigravity transcript ${conv.name} had ${errorLines} unparseable lines`);
      }

      const finalUpdatedAt = updatedAt || mtimeMs;
      if (finalUpdatedAt < sinceMs) continue;
      const projectPath = inferProjectPath(touchedPaths);
      if (projectFilter && projectPath && !isWithinPath(projectPath, projectFilter)) continue;

      if (turns.length === 0 && userPrompts.length === 0) continue;

      const primaryModel = [...modelCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

      sessions.push({
        id: conv.name,
        agent: "antigravity",
        projectPath,
        title: userPrompts[0]?.text.slice(0, 60) || conv.name,
        startedAt: startedAt === Number.MAX_SAFE_INTEGER ? finalUpdatedAt : startedAt,
        updatedAt: finalUpdatedAt,
        primaryModel,
        usage: totalUsage,
        turnCount: turns.length || userPrompts.length,
        compactionCount: 0,
        turns,
        userPrompts,
        toolCalls,
        triggeredSkills: [...triggeredSkills],
        source: "jsonl",
        hasCacheTelemetry: turns.some((t) => t.usage.cacheReadTokens > 0 || t.usage.inputTokens > 0),
      });
    }
  }

  return {
    agent: "antigravity",
    available,
    dataDir,
    sessions,
    mcpConfigs,
    contextFiles,
    extraSkillUsage,
    warnings,
  };
}
