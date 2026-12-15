# better-harness (`bh`)

Local AI coding agent **Harness Profiler, Optimizer & Usage Insights** for **Claude Code (`~/.claude`)**, **Codex (`~/.codex`)**, and **Antigravity (`~/.gemini`)**.

100% local, zero runtime dependencies, deterministic scanning with optional read-only MCP schema probing and single-file offline HTML reports.

## What It Audits & Generates

1. **Token Attribution** — Total spend, cache hit rate, per-agent/model/project breakdown, static per-turn context tax (`CLAUDE.md`/`AGENTS.md` + skill catalogs + MCP schemas), noisy tool output bloat, and context-snowballing sessions.
2. **MCP ROI Audit + Live Schema Probe (`--probe-mcp`)** — Compares schema tokens injected every turn against actual call counts & response sizes (`zombie`, `low-roi`, `noisy`, `healthy`, plus `idle` for Codex plugins whose schema size is not stored on disk and so is not counted as waste). With `--probe-mcp`, speaks read-only JSON-RPC 2.0 (`initialize` -> `tools/list`) to stdio and HTTP MCP servers for exact tool counts, byte sizes, and heaviest tools.
3. **Skill Lifecycle** — Cross-references `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.gemini/config/skills` against real invocation logs to surface `unused`, `low-use`, `bloatedDescription`, broken symlinks, and duplicate copies.
4. **Habit -> Skill Mining** — Clusters recurring prompts you typed yourself (agent-injected text, sub-agent threads, and `codex exec` runs are skipped) and high-frequency domain CLI workflows into starter `SKILL.md` drafts.
5. **Model Tiering & Offloading** — Scores flagship/`xhigh` sessions on complexity and highlights low-complexity work (`read-only-qa`, `quick-ops`, `summary-docs`, `small-single-edit`) suitable for lighter/faster models.
6. **Offline HTML Insights (`bh insights` / `--format html`)** — Single-file self-contained HTML dashboard combining all quantitative harness metrics with qualitative insights (`awesome-skills/insights` compatible schema), plus `bh transcript` (`head_tail` extraction) for agent-assisted narrative synthesis.

## Quick Start

```bash
npm install
npm run build

# Full audit (terminal)
node dist/cli.js audit --days 30

# Live read-only MCP schema probing
node dist/cli.js mcp --probe-mcp --probe-timeout 5000

# Single-file offline HTML Insights + Harness report
node dist/cli.js insights --days 30 --out harness-insights.html --open

# Extract a bounded head_tail transcript for qualitative review
node dist/cli.js transcript --agent claude --session <session-id> --max-chars 18000

# Merge LLM-synthesized qualitative insights JSON into HTML report
node dist/cli.js insights --days 30 --insights-json insights.json --out report.html

# Focused subcommands
node dist/cli.js tokens --days 14
node dist/cli.js skills
node dist/cli.js habits --export-drafts ./skill-drafts
node dist/cli.js models

# Install the Agent Skill so Claude Code / Codex / Antigravity can run & apply audits
node dist/cli.js install-skill --agent all --dry-run
node dist/cli.js install-skill --agent all
```

## Privacy

All log parsing, MCP probing, clustering, and HTML generation run locally on your machine. Prompt samples and transcripts redact common API keys, emails, and long hex tokens by default (use `--no-redact` to disable).

## Acknowledgments

- Built-in `/insights` workflow, `head_tail` transcript extraction, narrative JSON schema, and single-file HTML report design are inspired by and compatible with [`awesome-skills/insights`](https://github.com/awesome-skills/insights) (MIT License).
- Read-only MCP JSON-RPC `initialize` -> `tools/list` schema probing is inspired by [`cudababy-dev/mcp-token-audit`](https://github.com/cudababy-dev/mcp-token-audit).

## License

[MIT](LICENSE). Third-party attributions are listed in [NOTICE](NOTICE).
