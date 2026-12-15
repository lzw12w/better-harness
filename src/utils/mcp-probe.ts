import { spawn } from "node:child_process";
import type { McpProbeStatus, McpServerConfig } from "../types.js";
import { estimateBytesTokens } from "./tokens.js";

export interface McpToolSchema {
  name?: string;
  description?: string;
  inputSchema?: unknown;
  [key: string]: unknown;
}

export interface McpProbeResult {
  status: McpProbeStatus;
  toolCount?: number;
  schemaBytes?: number;
  schemaTokensEstimate?: number;
  heaviestTools?: Array<{ name: string; schemaTokens: number }>;
  error?: string;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

function summarizeTools(tools: McpToolSchema[]): {
  toolCount: number;
  schemaBytes: number;
  schemaTokensEstimate: number;
  heaviestTools: Array<{ name: string; schemaTokens: number }>;
} {
  const schemaBytes = Buffer.byteLength(JSON.stringify(tools), "utf8");
  const schemaTokensEstimate = estimateBytesTokens(schemaBytes);
  const heaviestTools = tools
    .map((t) => ({
      name: String(t.name ?? "unnamed"),
      schemaTokens: estimateBytesTokens(
        Buffer.byteLength(JSON.stringify(t), "utf8")
      ),
    }))
    .sort((a, b) => b.schemaTokens - a.schemaTokens)
    .slice(0, 5);

  return {
    toolCount: tools.length,
    schemaBytes,
    schemaTokensEstimate,
    heaviestTools,
  };
}

class StdioJsonRpcStream {
  private buffer = Buffer.alloc(0);

  push(chunk: Buffer): JsonRpcResponse[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: JsonRpcResponse[] = [];

    while (this.buffer.length > 0) {
      // Check for Content-Length framing first
      const headPreview = this.buffer.subarray(0, 64).toString("utf8");
      if (/^Content-Length:\s*\d+/i.test(headPreview)) {
        const sepIdx = this.buffer.indexOf("\r\n\r\n");
        const lfSepIdx = this.buffer.indexOf("\n\n");
        let headerEnd = -1;
        let sepLen = 4;
        if (sepIdx !== -1 && (lfSepIdx === -1 || sepIdx < lfSepIdx)) {
          headerEnd = sepIdx;
          sepLen = 4;
        } else if (lfSepIdx !== -1) {
          headerEnd = lfSepIdx;
          sepLen = 2;
        }
        if (headerEnd === -1) break;

        const headerStr = this.buffer.subarray(0, headerEnd).toString("utf8");
        const lenMatch = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!lenMatch) {
          // Malformed header line, skip to next line
          const nl = this.buffer.indexOf("\n");
          if (nl === -1) break;
          this.buffer = this.buffer.subarray(nl + 1);
          continue;
        }
        const bodyLen = Number(lenMatch[1]);
        const totalLen = headerEnd + sepLen + bodyLen;
        if (this.buffer.length < totalLen) break;

        const bodyStr = this.buffer
          .subarray(headerEnd + sepLen, totalLen)
          .toString("utf8")
          .trim();
        this.buffer = this.buffer.subarray(totalLen);
        if (bodyStr) {
          try {
            messages.push(JSON.parse(bodyStr) as JsonRpcResponse);
          } catch {
            // ignore non-JSON payload
          }
        }
        continue;
      }

      // Otherwise treat as newline-delimited JSON (ignoring non-JSON log lines)
      const nlIdx = this.buffer.indexOf("\n");
      if (nlIdx === -1) break;
      const line = this.buffer.subarray(0, nlIdx).toString("utf8").trim();
      this.buffer = this.buffer.subarray(nlIdx + 1);
      if (!line || !line.startsWith("{")) continue;
      try {
        messages.push(JSON.parse(line) as JsonRpcResponse);
      } catch {
        // ignore log/partial line
      }
    }

    return messages;
  }
}

async function probeStdioMcp(
  config: McpServerConfig,
  timeoutMs: number
): Promise<McpProbeResult> {
  const transport = config.transport;
  if (!transport || transport.type !== "stdio") {
    return { status: "estimated" };
  }

  return new Promise<McpProbeResult>((resolve) => {
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn> | undefined;

    const finish = (res: McpProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      if (child && !child.killed) {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          try {
            if (child && !child.killed) child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 250);
        killTimer.unref();
      }
      resolve(res);
    };

    const overallTimer = setTimeout(() => {
      finish({
        status: "timeout",
        error: `Timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);
    overallTimer.unref();

    try {
      child = spawn(transport.command, transport.args ?? [], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...(transport.env ?? {}) },
      });
    } catch (err) {
      finish({
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const parser = new StdioJsonRpcStream();
    const collectedTools: McpToolSchema[] = [];
    let nextId = 1;
    let initId = 0;
    let currentToolsId = 0;
    let pageCount = 0;
    let stderrTail = "";

    const sendMsg = (msg: Record<string, unknown>) => {
      if (!child?.stdin || child.stdin.destroyed) return;
      try {
        child.stdin.write(JSON.stringify(msg) + "\n");
      } catch {
        // ignore broken pipe
      }
    };

    child.on("error", (err) => {
      finish({
        status: "failed",
        error: err.message,
      });
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-400);
    });

    child.on("exit", (code) => {
      if (!settled) {
        finish({
          status: "failed",
          error:
            stderrTail.trim() ||
            `Process exited with code ${code ?? "unknown"} before tools/list`,
        });
      }
    });

    child.stdout?.on("data", (chunk: Buffer) => {
      const msgs = parser.push(chunk);
      for (const msg of msgs) {
        if (msg.id === initId) {
          if (msg.error) {
            finish({
              status: "failed",
              error: msg.error.message ?? "initialize error",
            });
            return;
          }
          sendMsg({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          });
          currentToolsId = ++nextId;
          sendMsg({
            jsonrpc: "2.0",
            id: currentToolsId,
            method: "tools/list",
            params: {},
          });
        } else if (msg.id === currentToolsId) {
          if (msg.error) {
            finish({
              status: "failed",
              error: msg.error.message ?? "tools/list error",
            });
            return;
          }
          const tools = Array.isArray(msg.result?.tools)
            ? (msg.result?.tools as McpToolSchema[])
            : [];
          collectedTools.push(...tools);

          const nextCursor =
            typeof msg.result?.nextCursor === "string"
              ? msg.result.nextCursor
              : undefined;
          if (nextCursor && pageCount < 5) {
            pageCount++;
            currentToolsId = ++nextId;
            sendMsg({
              jsonrpc: "2.0",
              id: currentToolsId,
              method: "tools/list",
              params: { cursor: nextCursor },
            });
          } else {
            const summary = summarizeTools(collectedTools);
            finish({
              status: "probed",
              ...summary,
            });
          }
        }
      }
    });

    initId = nextId;
    sendMsg({
      jsonrpc: "2.0",
      id: initId,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "better-harness", version: "0.2.0" },
      },
    });
  });
}

function parseJsonOrSse(bodyText: string, contentType: string | null): JsonRpcResponse | null {
  const trimmed = bodyText.trim();
  if (!trimmed) return null;
  if (contentType?.includes("text/event-stream") || trimmed.startsWith("data:") || trimmed.startsWith("event:")) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter((d) => d && d !== "[DONE]");
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(dataLines[i]) as JsonRpcResponse;
        if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
          return parsed;
        }
      } catch {
        // continue
      }
    }
    return null;
  }
  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    return null;
  }
}

async function probeHttpMcp(
  config: McpServerConfig,
  timeoutMs: number
): Promise<McpProbeResult> {
  const transport = config.transport;
  if (!transport || transport.type !== "http") {
    return { status: "estimated" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();

  const postRpc = async (
    payload: Record<string, unknown>,
    sessionId?: string
  ): Promise<{ res: Response; rpc: JsonRpcResponse | null }> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(transport.headers ?? {}),
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;

    const res = await fetch(transport.url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    const rpc = parseJsonOrSse(text, res.headers.get("content-type"));
    return { res, rpc };
  };

  try {
    const init = await postRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "better-harness", version: "0.2.0" },
      },
    });
    if (!init.res.ok) {
      return { status: "failed", error: `HTTP ${init.res.status}` };
    }
    const sessionId = init.res.headers.get("mcp-session-id") ?? undefined;
    if (init.rpc?.error) {
      return {
        status: "failed",
        error: init.rpc.error.message ?? "initialize error",
      };
    }

    const collectedTools: McpToolSchema[] = [];
    let cursor: string | undefined;
    let reqId = 2;
    for (let page = 0; page < 5; page++) {
      const list = await postRpc(
        {
          jsonrpc: "2.0",
          id: reqId++,
          method: "tools/list",
          params: cursor ? { cursor } : {},
        },
        sessionId
      );
      if (!list.res.ok) {
        return { status: "failed", error: `HTTP ${list.res.status}` };
      }
      if (list.rpc?.error) {
        return {
          status: "failed",
          error: list.rpc.error.message ?? "tools/list error",
        };
      }
      const tools = Array.isArray(list.rpc?.result?.tools)
        ? (list.rpc?.result?.tools as McpToolSchema[])
        : [];
      collectedTools.push(...tools);
      cursor =
        typeof list.rpc?.result?.nextCursor === "string"
          ? list.rpc.result.nextCursor
          : undefined;
      if (!cursor) break;
    }

    return {
      status: "probed",
      ...summarizeTools(collectedTools),
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return { status: "timeout", error: `Timed out after ${timeoutMs}ms` };
    }
    return {
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeMcpServer(
  config: McpServerConfig,
  timeoutMs = 5000
): Promise<McpProbeResult> {
  if (config.probeStatus === "disk-cache") {
    return {
      status: "disk-cache",
      toolCount: config.toolCount,
      schemaBytes: config.schemaBytes,
      schemaTokensEstimate: config.schemaTokensEstimate,
      heaviestTools: config.heaviestTools,
    };
  }
  if (!config.transport) {
    return { status: "estimated" };
  }
  if (config.transport.type === "stdio") {
    return probeStdioMcp(config, timeoutMs);
  }
  return probeHttpMcp(config, timeoutMs);
}

export async function probeAllMcpConfigs(
  configs: McpServerConfig[],
  options?: { timeoutMs?: number; concurrency?: number }
): Promise<{ warnings: string[] }> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const concurrency = Math.max(1, options?.concurrency ?? 4);
  const warnings: string[] = [];

  const queue = configs.filter(
    (c) => c.probeStatus !== "disk-cache" && Boolean(c.transport)
  );
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < queue.length) {
      const idx = cursor++;
      const cfg = queue[idx];
      const res = await probeMcpServer(cfg, timeoutMs);
      cfg.probeStatus = res.status;
      cfg.probeError = res.error;
      if (res.status === "probed") {
        cfg.toolCount = res.toolCount;
        cfg.schemaBytes = res.schemaBytes;
        cfg.schemaTokensEstimate = res.schemaTokensEstimate;
        cfg.heaviestTools = res.heaviestTools;
      } else if (res.status === "failed" || res.status === "timeout") {
        warnings.push(
          `MCP probe ${res.status} for ${cfg.agent}:${cfg.name}: ${res.error ?? "unknown error"}`
        );
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, queue.length) },
    () => worker()
  );
  await Promise.all(workers);

  return { warnings };
}
