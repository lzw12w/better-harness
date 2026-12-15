const INJECTED_PREFIXES = [
  "<command-name>",
  "<command-message>",
  "<local-command-",
  "<system-reminder>",
  "<task-notification>",
  "<environment_context>",
  "<permissions instructions>",
  "<collaboration_mode>",
  "<send_user_message_question_reply>",
  "<no retained transcript delta",
  "[Image: original ",
  "[Request interrupted by user",
  "# AGENTS.md instructions",
  "# Files mentioned by the user:",
  ">>> TRANSCRIPT DELTA START",
  "This session is being continued from a previous conversation",
  "Base directory for this skill:",
  "The following is the Codex agent history",
];

const INJECTED_MARKERS = [">>> TRANSCRIPT DELTA END", "Reviewed Codex session id:"];

// e.g. "[32] tool exec result: ..." replayed into reviewer/sub-agent threads
const REPLAYED_TOOL_LINE = /^\[\d+\] tool \S+ (?:call|result)\b/;
// e.g. ">>> PARENT TURN PERMISSION CONTEXT START" / ">>> APPROVAL REQUEST START" in approval-reviewer threads
const SECTION_MARKER = /^>>> [A-Z][A-Z0-9 _-]+ (?:START|END)\b/;

/**
 * True for text that agents inject into the user role (wrappers, replayed transcripts,
 * environment context) rather than something the user actually typed.
 */
export function isInjectedPrompt(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  for (const p of INJECTED_PREFIXES) {
    if (t.startsWith(p)) return true;
  }
  for (const m of INJECTED_MARKERS) {
    if (t.includes(m)) return true;
  }
  return REPLAYED_TOOL_LINE.test(t) || SECTION_MARKER.test(t);
}

const PASTE_WRAPPER = /<\/?pasted_content\b[^>]*>/g;

/** Removes UI wrappers (e.g. Claude Desktop's `<pasted_content>` tags) around text the user did type. */
export function stripPromptWrappers(text: string): string {
  return text.replace(PASTE_WRAPPER, "").trim();
}

/** Skill/slash command names that Claude Code records as `<command-name>/foo</command-name>`. */
export function extractSlashCommandNames(text: string): string[] {
  const out: string[] = [];
  const re = /<command-name>\/?([A-Za-z0-9_:.-]+)<\/command-name>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1]);
  return out;
}
