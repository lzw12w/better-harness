import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { McpServerConfig } from "../src/types.js";
import { probeAllMcpConfigs, probeMcpServer } from "../src/utils/mcp-probe.js";

test("probeMcpServer probes stdio MCP server with pagination and computes heaviestTools", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bh-mcp-stdio-"));
  const scriptPath = path.join(dir, "mock-mcp.mjs");
  fs.writeFileSync(
    scriptPath,
    `
import readline from "node:readline";
console.log("DEBUG banner: mock server starting");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05" } }) + "\\n");
  } else if (msg.method === "tools/list") {
    if (!msg.params?.cursor) {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            { name: "small_tool", description: "tiny", inputSchema: { type: "object" } }
          ],
          nextCursor: "page2"
        }
      }) + "\\n");
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            { name: "heavy_tool", description: "x".repeat(400), inputSchema: { type: "object", properties: { a: { type: "string" } } } }
          ]
        }
      }) + "\\n");
    }
  }
});
`,
    "utf8"
  );

  try {
    const cfg: McpServerConfig = {
      name: "mock-stdio",
      agent: "claude",
      scope: "global",
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [scriptPath],
      },
    };

    const res = await probeMcpServer(cfg, 4000);
    assert.equal(res.status, "probed");
    assert.equal(res.toolCount, 2);
    assert.ok((res.schemaBytes ?? 0) > 400);
    assert.ok((res.schemaTokensEstimate ?? 0) > 100);
    assert.equal(res.heaviestTools?.[0]?.name, "heavy_tool");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("probeMcpServer probes HTTP + SSE MCP server", async () => {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c.toString("utf8");
    });
    req.on("end", () => {
      const msg = JSON.parse(body);
      if (msg.method === "initialize") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "mcp-session-id": "sess-xyz",
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: "2024-11-05" },
          })
        );
      } else if (msg.method === "tools/list") {
        assert.equal(req.headers["mcp-session-id"], "sess-xyz");
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              tools: [
                { name: "http_tool_1", description: "desc", inputSchema: {} },
                { name: "http_tool_2", description: "desc2", inputSchema: {} },
              ],
            },
          })}\n\n`
        );
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  try {
    const cfg: McpServerConfig = {
      name: "mock-http",
      agent: "claude",
      scope: "global",
      transport: {
        type: "http",
        url: `http://127.0.0.1:${addr.port}/mcp`,
      },
    };
    const res = await probeMcpServer(cfg, 4000);
    assert.equal(res.status, "probed");
    assert.equal(res.toolCount, 2);
  } finally {
    server.close();
  }
});

test("probeAllMcpConfigs handles timeouts and missing commands gracefully", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bh-mcp-timeout-"));
  const sleepScript = path.join(dir, "hang.mjs");
  fs.writeFileSync(sleepScript, "setInterval(() => {}, 1000);", "utf8");

  try {
    const configs: McpServerConfig[] = [
      {
        name: "hanging",
        agent: "codex",
        scope: "global",
        transport: { type: "stdio", command: process.execPath, args: [sleepScript] },
      },
      {
        name: "missing-bin",
        agent: "codex",
        scope: "global",
        transport: { type: "stdio", command: "/nonexistent/binary/bh-missing" },
      },
      {
        name: "cached",
        agent: "antigravity",
        scope: "plugin",
        probeStatus: "disk-cache",
        toolCount: 10,
        schemaBytes: 5000,
        schemaTokensEstimate: 1316,
      },
    ];

    const res = await probeAllMcpConfigs(configs, { timeoutMs: 300 });
    assert.equal(configs[0].probeStatus, "timeout");
    assert.equal(configs[1].probeStatus, "failed");
    assert.equal(configs[2].probeStatus, "disk-cache");
    assert.equal(res.warnings.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
