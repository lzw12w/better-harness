# Insights JSON Schema Reference

Optional qualitative narrative schema passed to `bh insights --insights-json <file>` or `bh audit --format html --insights-json <file>`. All fields are optional; empty sections are omitted automatically. Adapted from `awesome-skills/insights` (MIT).

```json
{
  "header": {
    "title": "Better Harness & Usage Insights",
    "date_range": "2026-11-15 to 2026-12-15"
  },
  "at_a_glance": {
    "whats_working": "1-3 sentences grounded in observed sessions.",
    "whats_hindering": "1-3 sentences on top token sinks, MCP bloat, or workflow friction.",
    "quick_wins": "1-3 sentences on immediate high-ROI fixes.",
    "ambitious_workflows": "1-3 sentences on habits ready to become skills/subagents."
  },
  "project_areas": {
    "areas": [
      { "name": "Area Name", "session_count": 12, "description": "1-2 sentences." }
    ]
  },
  "interaction_style": {
    "narrative": "2-3 paragraphs separated by \\n\\n.",
    "key_pattern": "One concise takeaway sentence."
  },
  "execution_dimensions": {
    "instruction_handling": { "summary": "...", "examples": ["session-anchored example"] },
    "tool_execution": { "summary": "...", "examples": ["..."] },
    "verification_quality": { "summary": "...", "examples": ["..."] },
    "handoff_quality": { "summary": "...", "examples": ["..."] }
  },
  "execution_strengths": {
    "intro": "1 sentence framing.",
    "impressive_workflows": [
      { "title": "Short title", "description": "1-3 sentences with evidence." }
    ]
  },
  "reliability_risks": {
    "intro": "1 sentence framing.",
    "categories": [
      { "category": "Friction category", "description": "1-2 sentences.", "examples": ["..."] }
    ]
  },
  "suggestions": {
    "guidance_file_additions": [
      { "target_file": "AGENTS.md | CLAUDE.md", "addition": "## Rule\\n...", "why": "1 sentence with evidence." }
    ],
    "capabilities_to_try": [
      { "capability": "Skill / Subagent / Hook", "one_liner": "...", "why_for_you": "...", "example": "Optional snippet" }
    ],
    "usage_patterns": [
      { "title": "...", "suggestion": "...", "detail": "...", "copyable_prompt": "..." }
    ]
  },
  "on_the_horizon": {
    "intro": "1 sentence framing.",
    "opportunities": [
      { "title": "...", "whats_possible": "...", "how_to_try": "...", "copyable_prompt": "..." }
    ]
  },
  "fun_ending": {
    "headline": "One-line memorable moment",
    "detail": "1-2 sentences with context."
  }
}
```
