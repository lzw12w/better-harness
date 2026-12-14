# better-harness (`bh`)

Local AI coding agent **Harness Profiler & Optimizer** for **Claude Code (`~/.claude`)**, **Codex (`~/.codex`)**, and **Antigravity (`~/.gemini`)**.

100% local, zero runtime dependencies, zero-token deterministic scanning.

## What It Audits

1. **Token Attribution** — Total spend, cache hit rate, per-agent/model/project breakdown, static per-turn context tax (`CLAUDE.md`/`AGENTS.md` + skill catalogs + MCP schemas), noisy tool output bloat, and context-snowballing sessions.
2. **MCP ROI Audit** — Schema tokens injected every turn vs actual call count and response payload size, grading servers into `zombie`, `low-roi`, `noisy`, and `healthy`.
3. **Skill Lifecycle** — Cross-references `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.gemini/config/skills` against real invocation logs to surface `unused`, `low-use`, `bloatedDescription`, and duplicate copies.
4. **Habit -> Skill Mining** — Clusters recurring user prompt intents and high-frequency domain CLI workflows into ready-to-edit `SKILL.md` drafts.
5. **Model Tiering & Offloading** — Scores flagship/`xhigh` sessions on complexity and highlights low-complexity work (`read-only-qa`, `quick-ops`, `summary-docs`, `small-single-edit`) that can run on lighter/faster models.

## Quick Start

```bash
npm install
npm run build

# Full audit (last 30 days)
node dist/cli.js audit --days 30

# Focused views
node dist/cli.js tokens --days 14
node dist/cli.js mcp
node dist/cli.js skills
node dist/cli.js habits --export-drafts ./skill-drafts
node dist/cli.js models

# Machine-readable JSON or Markdown report
node dist/cli.js audit --format json
node dist/cli.js audit --format md --out harness-report.md

# Install the Agent Skill so Claude Code / Codex / Antigravity can run & apply audits
node dist/cli.js install-skill --agent all --dry-run
node dist/cli.js install-skill --agent all
```

## Privacy

All log parsing, clustering, and scoring run locally on your machine. Prompt samples in habit reports redact common API tokens, emails, and long hex hashes by default (use `--no-redact` to disable).
