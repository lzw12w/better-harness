#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { runFullAudit } from "./analyzers/index.js";
import {
  installBetterHarnessSkill,
  type InstallTargetAgent,
} from "./commands/install-skill.js";
import { formatJsonReport } from "./formatters/json.js";
import { formatMarkdownReport, type ReportSection } from "./formatters/markdown.js";
import { formatTerminalReport } from "./formatters/terminal.js";
import type { AgentId } from "./types.js";

const VERSION = "0.1.0";

function printHelp(): void {
  const help = `
better-harness (bh) v${VERSION} — Local AI Coding Agent Harness Profiler & Optimizer

Usage:
  bh [command] [options]

Commands:
  audit           Full harness audit across tokens, MCPs, skills, habits & models (default)
  tokens          Token attribution, static context tax & expensive sessions
  mcp             MCP server schema tax & ROI audit
  skills          Installed skills audit (unused, low-use, bloated, duplicates)
  habits          Recurring prompt & CLI habits + starter SKILL.md drafts
  models          Model tiering & lightweight offloading opportunities
  install-skill   Install the better-harness Agent Skill into ~/.agents / agent dirs

Options:
  --days <n>            Lookback window in days (default: 30)
  --agent <name>        all | claude | codex | antigravity (for install-skill also: shared)
  --project <path>      Filter sessions & context files to a workspace path
  --format <fmt>        terminal | md | json (default: terminal)
  --out <file>          Write output to a file instead of stdout
  --export-drafts <dir> Write starter SKILL.md drafts from habits command into <dir>
  --dry-run             Preview changes without writing (install-skill)
  --no-redact           Disable prompt secret/email redaction
  -h, --help            Show help
  -v, --version         Show version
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

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      days: { type: "string", default: "30" },
      agent: { type: "string", default: "all" },
      project: { type: "string" },
      format: { type: "string", default: "terminal" },
      out: { type: "string" },
      "export-drafts": { type: "string" },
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

  const validSections: ReportSection[] = [
    "audit",
    "tokens",
    "mcp",
    "skills",
    "habits",
    "models",
  ];
  if (!validSections.includes(command as ReportSection)) {
    throw new Error(`Unknown command "${command}". Run "bh --help" for usage.`);
  }
  const section = command as ReportSection;

  const days = Number(values.days);
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error(`Invalid --days value "${values.days}". Must be a positive number.`);
  }

  const report = await runFullAudit({
    days,
    agents: parseAgentList(values.agent ?? "all"),
    projectFilter: values.project ? path.resolve(values.project) : undefined,
    redact: !values["no-redact"],
  });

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
    if (values.format !== "json") {
      process.stderr.write(`Exported habit SKILL.md drafts to ${absDir}\n`);
    }
  }

  let output = "";
  const fmt = (values.format ?? "terminal").toLowerCase();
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
  } else if (fmt === "terminal" || fmt === "text") {
    output = formatTerminalReport(report, section, !values.out && Boolean(process.stdout.isTTY));
  } else {
    throw new Error(`Unknown --format "${fmt}". Use terminal, md, or json.`);
  }

  if (values.out) {
    const outPath = path.resolve(values.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, "utf8");
    if (fmt !== "json") {
      process.stdout.write(`Report written to ${outPath}\n`);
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
