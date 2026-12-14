---
name: better-harness
description: Audit local AI agent token spend, MCP schema tax, unused or bloated skills, recurring prompt habits, and model offloading opportunities, then apply approved harness optimizations.
---

# Better Harness Optimizer

Use this skill when the user wants to understand where their tokens went, clean up unused MCPs or skills, turn recurring habits into skills, or decide which tasks to route to lighter models.

## Workflow

1. **Run deterministic local telemetry first (0 LLM tokens)**:
   - Run `bh audit --days 30 --format json` (if `bh` is not on `PATH`, try `npx better-harness audit --days 30 --format json` or `node <repo>/dist/cli.js audit --days 30 --format json`).
   - Optionally narrow scope with `--agent claude|codex|antigravity` or `--project <path>`.

2. **Analyze the JSON report with semantic judgment**:
   - **Token Attribution (`tokenAttribution`)**: Identify static per-turn context tax (`AGENTS.md`/`CLAUDE.md`, skill catalogs, MCP schemas), noisiest tools (`toolBloat`), and context-snowballing sessions (`expensiveSessions`, `compactedSessionsCount`).
   - **MCP ROI (`mcpAudit`)**: Flag `zombie` (0 calls), `low-roi`, and `noisy` servers with exact config paths.
   - **Skill Lifecycle (`skillAudit`)**: Distinguish truly unused skills vs seasonal skills (check `lifetimeTriggers`), flag `bloatedDescription` (`>120` catalog tokens), and note `duplicateGroups`.
   - **Habit -> Skill Mining (`habitMining`)**: Inspect `promptClusters` and `commandPatterns`. Filter out one-off coincidence; for genuinely reusable workflows, refine the `draftSkillMd` with crisp trigger criteria (`<80` tokens in `description`) and concrete steps.
   - **Model Offloading (`modelRouting`)**: Review `byBucket` (`read-only-qa`, `quick-ops`, `summary-docs`, `small-single-edit`) and `xhighSessionsCount` to suggest concrete routing rules (e.g. which subagents/tasks to delegate to Haiku/Flash/Mini and when to lower reasoning effort).

3. **Present a Prioritized Optimization Plan (P0 / P1 / P2)**:
   - Cite exact numbers, estimated token/cost savings, and exact file paths.
   - Include concrete diffs or `SKILL.md` drafts for review.

4. **Safety Gate (Confirmation Required Before Any Mutation)**:
   - NEVER edit `~/.claude.json`, `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`, or delete/archive skills without explicit user confirmation on which specific items to apply.
   - Before modifying any config file, create a `.bh.bak` backup alongside it.
   - After applying approved changes, re-run `bh audit` to verify the updated baseline.
