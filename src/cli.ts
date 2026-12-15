#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { collectHarnessData } from "./adapters/index.js";
import { runFullAudit } from "./analyzers/index.js";
import { normalizeInsightsNarrative } from "./analyzers/insights-builder.js";
import { exportSessionMetadataForInsights } from "./commands/insights.js";
import {
  installBetterHarnessSkill,
  type InstallTargetAgent,
} from "./commands/install-skill.js";
import {
  extractSessionTranscript,
  type TranscriptMode,
} from "./commands/transcript.js";
import { formatHtmlReport } from "./formatters/html.js";
import { formatJsonReport } from "./formatters/json.js";
import { formatMarkdownReport, type ReportSection } from "./formatters/markdown.js";
import { formatTerminalReport } from "./formatters/terminal.js";
import type { AgentId } from "./types.js";
import { safeReadJson } from "./utils/fs.js";

const VERSION = readPackageVersion();

function readPackageVersion(): string {
  const pkg = safeReadJson<{ version?: string }>(
    fileURLToPath(new URL("../package.json", import.meta.url))
  );
  return pkg?.version ?? "0.0.0";
}

function printHelp(): void {
  const help = `
better-harness (bh) v${VERSION} — Local AI Coding Agent Harness Profiler & Optimizer

Usage:
  bh [command] [options]

Commands:
  audit           Full harness audit across tokens, MCPs, skills, habits & models (default)
  insights        Combined quantitative + qualitative HTML usage & harness report
  transcript      Extract head_tail / head / tail transcript for a single session
  tokens          Token attribution, static context tax & expensive sessions
  mcp             MCP server schema tax & ROI audit (add --probe-mcp for live JSON-RPC)
  skills          Installed skills audit (unused, low-use, bloated, duplicates)
  habits          Recurring prompt & CLI habits + starter SKILL.md drafts
  models          Model tiering & lightweight offloading opportunities
  install-skill   Install the better-harness Agent Skill into ~/.agents / agent dirs

Options:
  --days <n>               Lookback window in days (default: 30)
  --agent <name>           all | claude | codex | antigravity (for install-skill also: shared)
  --project <path>         Filter sessions & context files to a workspace path
  --format <fmt>           terminal | md | json | html (default: terminal; insights defaults to html)
  --out <file>             Write output to a file instead of stdout
  --probe-mcp              Probe configured stdio/HTTP MCP servers via read-only tools/list
  --probe-timeout <ms>     Per-server MCP probe timeout in ms (default: 5000)
  --insights-json <file>   Merge qualitative insights JSON (awesome-skills/insights schema)
  --export-sessions <dir>  Export per-session metadata JSON files for agent sampling
  --limit <n>              Max sessions exported by --export-sessions (default: 60)
  --session <id>           Session ID (for transcript command)
  --mode <m>               head_tail | head | tail (for transcript command, default: head_tail)
  --max-chars <n>          Character budget for transcript command (default: 18000)
  --export-drafts <dir>    Write starter SKILL.md drafts from habits command into <dir>
  --open                   Open generated HTML report in default browser (insights)
  --dry-run                Preview changes without writing (install-skill)
  --no-redact              Disable prompt secret/email redaction
  -h, --help               Show help
  -v, --version            Show version
`;
  process.stdout.write(help.trimStart());
}

function parseAgentList(raw: string): AgentId[] {
  if (!raw || raw === "all") return ["claude", "codex", "antigravity"];
  const valid: AgentId[] = [];
  for (const part of raw.split(",").map((s) => s.trim().toLowerCase())) {
    if (part === "claude" || part === "codex" || part === "antigravity") {
      valid.push(part);
    }
  }
  if (valid.length === 0) {
    throw new Error(`Invalid --agent value "${raw}". Use all, claude, codex, or antigravity.`);
  }
  return valid;
}

function openFileInBrowser(filePath: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args =
    process.platform === "win32" ? ["/c", "start", "", filePath] : [filePath];
  const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
  child.unref();
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      days: { type: "string", default: "30" },
      agent: { type: "string", default: "all" },
      project: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
      "probe-mcp": { type: "boolean", default: false },
      "probe-timeout": { type: "string", default: "5000" },
      "insights-json": { type: "string" },
      "export-sessions": { type: "string" },
      limit: { type: "string", default: "60" },
      session: { type: "string" },
      mode: { type: "string", default: "head_tail" },
      "max-chars": { type: "string", default: "18000" },
      "export-drafts": { type: "string" },
      open: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "no-redact": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (values.help) {
    printHelp();
    return;
  }
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const command = (positionals[0] ?? "audit").toLowerCase();

  if (command === "install-skill") {
    const target = (values.agent ?? "all").toLowerCase() as InstallTargetAgent;
    const allowed: InstallTargetAgent[] = [
      "claude",
      "codex",
      "antigravity",
      "shared",
      "all",
    ];
    if (!allowed.includes(target)) {
      throw new Error(`Invalid --agent "${target}" for install-skill.`);
    }
    const res = installBetterHarnessSkill({
      agent: target,
      dryRun: Boolean(values["dry-run"]),
    });
    if (values.format === "json") {
      process.stdout.write(formatJsonReport(res));
      return;
    }
    for (const t of res.targets) {
      const bak = t.backupPath ? ` (backup: ${t.backupPath})` : "";
      process.stdout.write(`[${t.status}] ${t.agent} -> ${t.destDir}${bak}\n`);
    }
    return;
  }

  if (command === "transcript") {
    const agentRaw = (values.agent ?? "").toLowerCase();
    if (agentRaw !== "claude" && agentRaw !== "codex" && agentRaw !== "antigravity") {
      throw new Error(`transcript requires --agent claude|codex|antigravity.`);
    }
    const sessionId = values.session?.trim();
    if (!sessionId) {
      throw new Error(`transcript requires --session <id>.`);
    }
    const mode = (values.mode ?? "head_tail").toLowerCase() as TranscriptMode;
    if (mode !== "head_tail" && mode !== "head" && mode !== "tail") {
      throw new Error(`Invalid --mode "${mode}". Use head_tail, head, or tail.`);
    }
    const maxChars = Number(values["max-chars"]);
    if (!Number.isFinite(maxChars) || maxChars <= 0) {
      throw new Error(`Invalid --max-chars "${values["max-chars"]}".`);
    }
    const extracted = await extractSessionTranscript({
      agent: agentRaw,
      sessionId,
      mode,
      maxChars,
      redact: !values["no-redact"],
    });
    if ((values.format ?? "").toLowerCase() === "json") {
      process.stdout.write(formatJsonReport(extracted));
    } else {
      process.stdout.write(
        extracted.transcript
          ? `${extracted.transcript}\n`
          : `No transcript blocks found for ${agentRaw}:${sessionId}\n`
      );
    }
    return;
  }

  const isInsights = command === "insights";
  const validSections: ReportSection[] = [
    "audit",
    "tokens",
    "mcp",
    "skills",
    "habits",
    "models",
  ];
  if (!isInsights && !validSections.includes(command as ReportSection)) {
    throw new Error(`Unknown command "${command}". Run "bh --help" for usage.`);
  }
  const section: ReportSection = isInsights ? "audit" : (command as ReportSection);

  const days = Number(values.days);
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error(`Invalid --days value "${values.days}". Must be a positive number.`);
  }
  const probeTimeoutMs = Number(values["probe-timeout"]);
  if (!Number.isFinite(probeTimeoutMs) || probeTimeoutMs <= 0) {
    throw new Error(`Invalid --probe-timeout "${values["probe-timeout"]}".`);
  }

  const auditOpts = {
    days,
    agents: parseAgentList(values.agent ?? "all"),
    projectFilter: values.project ? path.resolve(values.project) : undefined,
    redact: !values["no-redact"],
    probeMcp: Boolean(values["probe-mcp"]),
    probeTimeoutMs,
  };

  const report = await runFullAudit(auditOpts);

  if (values["insights-json"]) {
    const rawInsights = safeReadJson(path.resolve(values["insights-json"]));
    if (!rawInsights) {
      throw new Error(`Could not parse --insights-json file: ${values["insights-json"]}`);
    }
    report.insights = normalizeInsightsNarrative(rawInsights);
  }

  const fmt = (values.format ?? (isInsights ? "html" : "terminal")).toLowerCase();

  if (values["export-sessions"]) {
    const collected = await collectHarnessData({
      ...auditOpts,
      probeMcp: false,
    });
    const allSessions = [
      ...collected.adapters.claude.sessions,
      ...collected.adapters.codex.sessions,
      ...collected.adapters.antigravity.sessions,
    ];
    const limit = Math.max(1, Number(values.limit) || 60);
    const exp = exportSessionMetadataForInsights(
      report,
      allSessions,
      values["export-sessions"],
      limit
    );
    if (fmt !== "json") {
      process.stderr.write(
        `Exported ${exp.exportedCount} session metadata files to ${exp.metadataDir}\n`
      );
    }
  }

  // Optional habit drafts export
  const exportDir = values["export-drafts"];
  if (exportDir && (section === "habits" || section === "audit")) {
    const absDir = path.resolve(exportDir);
    fs.mkdirSync(absDir, { recursive: true });
    for (const h of report.habitMining.promptClusters) {
      const skillDir = path.join(absDir, h.suggestedSkillName);
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), h.draftSkillMd, "utf8");
    }
    for (const cp of report.habitMining.commandPatterns) {
      const skillDir = path.join(absDir, cp.suggestedSkillName);
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, "SKILL.md"), cp.draftSkillMd, "utf8");
    }
    if (fmt !== "json") {
      process.stderr.write(`Exported habit SKILL.md drafts to ${absDir}\n`);
    }
  }

  let output = "";
  if (fmt === "json") {
    const payload =
      section === "audit"
        ? report
        : {
            generatedAt: report.generatedAt,
            windowDays: report.windowDays,
            summary: report.summary,
            data:
              section === "tokens"
                ? report.tokenAttribution
                : section === "mcp"
                  ? report.mcpAudit
                  : section === "skills"
                    ? report.skillAudit
                    : section === "habits"
                      ? report.habitMining
                      : report.modelRouting,
            warnings: report.warnings,
          };
    output = formatJsonReport(payload);
  } else if (fmt === "md" || fmt === "markdown") {
    output = formatMarkdownReport(report, section);
  } else if (fmt === "html") {
    output = formatHtmlReport(report, { section });
  } else if (fmt === "terminal" || fmt === "text") {
    output = formatTerminalReport(
      report,
      section,
      !values.out && Boolean(process.stdout.isTTY)
    );
  } else {
    throw new Error(`Unknown --format "${fmt}". Use terminal, md, html, or json.`);
  }

  let targetOutPath = values.out ? path.resolve(values.out) : undefined;
  if (!targetOutPath && isInsights && values.open && fmt === "html") {
    targetOutPath = path.join(os.homedir(), ".better-harness", "report.html");
  }

  if (targetOutPath) {
    fs.mkdirSync(path.dirname(targetOutPath), { recursive: true });
    fs.writeFileSync(targetOutPath, output, "utf8");
    if (fmt !== "json") {
      process.stdout.write(`Report written to ${targetOutPath}\n`);
    }
    if (values.open && fmt === "html") {
      openFileInBrowser(targetOutPath);
    }
  } else {
    process.stdout.write(output);
  }
}

main().catch((err) => {
  process.stderr.write(
    `Error: ${err instanceof Error ? err.message : String(err)}\n`
  );
  process.exitCode = 1;
});
