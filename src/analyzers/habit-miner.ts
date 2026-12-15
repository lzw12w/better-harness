import type { CollectedHarnessData } from "../adapters/index.js";
import type {
  AgentId,
  CommandWorkflowPattern,
  HabitMiningReport,
  PromptCluster,
  SessionRecord,
  UserPromptRecord,
} from "../types.js";
import { isInjectedPrompt } from "../utils/prompts.js";
import { redactSensitiveText } from "../utils/redaction.js";

const STOP_CONFIRMATIONS = new Set([
  "ok",
  "okay",
  "yes",
  "no",
  "yep",
  "sure",
  "go",
  "proceed",
  "continue",
  "done",
  "thanks",
  "thank you",
  "lgtm",
  "继续",
  "好的",
  "好",
  "可以",
  "行",
  "谢谢",
  "确认",
  "开始",
  "执行",
  "是",
  "否",
]);

const GENERIC_COMMANDS = new Set([
  "ls",
  "cd",
  "cat",
  "echo",
  "pwd",
  "head",
  "tail",
  "rg",
  "grep",
  "find",
  "wc",
  "sed",
  "awk",
  "mkdir",
  "rm",
  "cp",
  "mv",
  "touch",
  "which",
  "env",
  "export",
  "true",
  "false",
  "printf",
  "xargs",
  "sort",
  "uniq",
  "chmod",
  "sleep",
]);

const EN_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "have",
  "please",
  "help",
  "want",
  "need",
  "make",
  "check",
  "look",
  "here",
  "what",
  "when",
  "how",
  "can",
  "you",
  "are",
]);

function normalizePromptForFeatures(text: string): {
  cleaned: string;
  tokens: Set<string>;
  prefixKey: string;
} {
  const cleaned = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\/[\w./-]+/g, " ")
    .replace(/\b[0-9a-f]{8,}\b/gi, " ")
    .replace(/\d+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  const tokens = new Set<string>();
  const asciiWords = cleaned.match(/[a-z]{3,}/g) ?? [];
  for (const w of asciiWords) {
    if (!EN_STOPWORDS.has(w)) tokens.add(w);
  }

  // CJK character bigrams
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  const prefixKey = cleaned.replace(/\s+/g, "").slice(0, 14);
  return { cleaned, tokens, prefixKey };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  return inter / (a.size + b.size - inter);
}

/**
 * Names a cluster after English words that recur across its prompts, so one prompt's
 * incidental words (file names, device models) do not end up in the skill name.
 */
function nameFromSharedWords(tokenSets: Array<Set<string>>, fallback: string): string {
  const counts = new Map<string, number>();
  for (const set of tokenSets) {
    for (const t of set) {
      if (/^[a-z]{3,}$/.test(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  const minShare = Math.max(2, Math.ceil(tokenSets.length / 2));
  const words = [...counts.entries()]
    .filter(([, n]) => n >= minShare)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([w]) => w);
  return words.length > 0 ? slugify(words.join(" "), fallback) : fallback;
}

function slugify(text: string, fallback: string): string {
  const ascii = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  return ascii || fallback;
}

function buildDraftSkillMd(opts: {
  name: string;
  description: string;
  samples: string[];
  tools: string[];
}): string {
  const safeDesc = opts.description.replace(/"/g, "'");
  const toolLine =
    opts.tools.length > 0
      ? `Typical tools observed: ${opts.tools.join(", ")}.`
      : "Use standard workspace read/edit/run tools.";
  const sampleBullets = opts.samples
    .slice(0, 3)
    .map((s) => `- "${s.slice(0, 100).replace(/\n/g, " ")}"`)
    .join("\n");

  return [
    "---",
    `name: ${opts.name}`,
    `description: "${safeDesc}"`,
    "---",
    "",
    `# ${opts.name}`,
    "",
    "## When to use",
    "Trigger this skill when the user request matches recurring workflow:",
    sampleBullets,
    "",
    "## Steps",
    `1. Confirm target scope and inputs (${toolLine})`,
    "2. Execute the recurring checks/transformations consistently.",
    "3. Summarize results concisely with exact paths and verification output.",
    "",
  ].join("\n");
}

export function analyzeHabits(
  data: CollectedHarnessData,
  options: { redact: boolean }
): HabitMiningReport {
  const allSessions: SessionRecord[] = [
    ...data.adapters.claude.sessions,
    ...data.adapters.codex.sessions,
    ...data.adapters.antigravity.sessions,
  ];
  const sessionMap = new Map<string, SessionRecord>();
  const allPrompts: UserPromptRecord[] = [];

  for (const s of allSessions) {
    sessionMap.set(`${s.agent}::${s.id}`, s);
    if (s.nonInteractive) continue;
    for (const p of s.userPrompts) {
      allPrompts.push(p);
    }
  }

  // Filter meaningful prompts
  const candidates: Array<{
    prompt: UserPromptRecord;
    cleaned: string;
    tokens: Set<string>;
    prefixKey: string;
  }> = [];

  for (const p of allPrompts) {
    const trimmed = p.text.trim();
    if (trimmed.startsWith("/") && trimmed.split(/\s+/).length === 1) continue;
    if (isInjectedPrompt(trimmed)) continue;
    const compact = trimmed.replace(/\s+/g, "");
    if (compact.length < 10) continue;
    if (STOP_CONFIRMATIONS.has(trimmed.toLowerCase())) continue;

    const feat = normalizePromptForFeatures(trimmed);
    if (feat.tokens.size < 2) continue;
    candidates.push({ prompt: p, ...feat });
  }

  // Greedy single-pass clustering
  interface ClusterState {
    centroidTokens: Set<string>;
    prefixKeys: Set<string>;
    items: typeof candidates;
  }
  const clusters: ClusterState[] = [];

  for (const item of candidates) {
    let bestCluster: ClusterState | null = null;
    let bestScore = 0;

    for (const c of clusters) {
      if (item.prefixKey.length >= 10 && c.prefixKeys.has(item.prefixKey)) {
        bestCluster = c;
        bestScore = 1;
        break;
      }
      const sim = jaccard(item.tokens, c.centroidTokens);
      if (sim >= 0.32 && sim > bestScore) {
        bestScore = sim;
        bestCluster = c;
      }
    }

    if (bestCluster) {
      bestCluster.items.push(item);
      if (item.prefixKey.length >= 10) bestCluster.prefixKeys.add(item.prefixKey);
      // Merge up to 30 representative tokens to keep centroid bounded
      if (bestCluster.centroidTokens.size < 30) {
        for (const t of item.tokens) {
          bestCluster.centroidTokens.add(t);
        }
      }
    } else {
      clusters.push({
        centroidTokens: new Set(item.tokens),
        prefixKeys: new Set(item.prefixKey.length >= 10 ? [item.prefixKey] : []),
        items: [item],
      });
    }
  }

  const minCount = candidates.length < 50 ? 2 : 3;
  const promptClusters: PromptCluster[] = [];

  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    const distinctSessionKeys = new Set(
      c.items.map((x) => `${x.prompt.agent}::${x.prompt.sessionId}`)
    );
    if (c.items.length < minCount || distinctSessionKeys.size < 2) continue;

    const agents = new Set<AgentId>();
    const toolCounts = new Map<string, number>();
    let totalSessionTokens = 0;

    for (const sk of distinctSessionKeys) {
      const s = sessionMap.get(sk);
      if (!s) continue;
      agents.add(s.agent);
      totalSessionTokens += s.usage.totalTokens;
      for (const tc of s.toolCalls) {
        toolCounts.set(tc.name, (toolCounts.get(tc.name) ?? 0) + 1);
      }
    }

    const topTools = [...toolCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([n]) => n);

    const uniqueSamples: string[] = [];
    for (const item of c.items) {
      const raw = item.prompt.text.replace(/\s+/g, " ").trim();
      const safe = options.redact ? redactSensitiveText(raw) : raw;
      const truncated = safe.length > 140 ? safe.slice(0, 137) + "..." : safe;
      if (!uniqueSamples.includes(truncated)) {
        uniqueSamples.push(truncated);
      }
      if (uniqueSamples.length >= 3) break;
    }

    const label = uniqueSamples[0]?.slice(0, 50) || `Workflow ${i + 1}`;
    const suggestedSkillName = nameFromSharedWords(
      c.items.map((it) => it.tokens),
      `workflow-habit-${promptClusters.length + 1}`
    );

    promptClusters.push({
      id: `habit-${promptClusters.length + 1}`,
      suggestedSkillName,
      label,
      occurrences: c.items.length,
      distinctSessions: distinctSessionKeys.size,
      agents: [...agents],
      totalSessionTokens,
      topTools,
      samplePrompts: uniqueSamples,
      draftSkillMd: buildDraftSkillMd({
        name: suggestedSkillName,
        description: `Automate recurring workflow: ${label}`,
        samples: uniqueSamples,
        tools: topTools,
      }),
    });
  }

  promptClusters.sort((a, b) => b.occurrences - a.occurrences);

  // Command workflow patterns
  const cmdMap = new Map<
    string,
    {
      count: number;
      errors: number;
      sessions: Set<string>;
      agents: Set<AgentId>;
    }
  >();

  for (const s of allSessions) {
    for (const tc of s.toolCalls) {
      if (!tc.commandPrefix) continue;
      const baseBin = tc.commandPrefix.split(" ")[0];
      if (GENERIC_COMMANDS.has(baseBin)) continue;

      let entry = cmdMap.get(tc.commandPrefix);
      if (!entry) {
        entry = {
          count: 0,
          errors: 0,
          sessions: new Set(),
          agents: new Set(),
        };
        cmdMap.set(tc.commandPrefix, entry);
      }
      entry.count++;
      if (tc.isError) entry.errors++;
      entry.sessions.add(`${s.agent}::${s.id}`);
      entry.agents.add(s.agent);
    }
  }

  const commandPatterns: CommandWorkflowPattern[] = [...cmdMap.entries()]
    .filter(([, v]) => v.count >= 8 && v.sessions.size >= 3)
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 8)
    .map(([prefix, v]) => {
      const skillName = `${slugify(prefix, "cli-workflow")}-helper`;
      return {
        commandPrefix: prefix,
        count: v.count,
        distinctSessions: v.sessions.size,
        errorRate: v.count > 0 ? v.errors / v.count : 0,
        agents: [...v.agents],
        suggestedSkillName: skillName,
        draftSkillMd: buildDraftSkillMd({
          name: skillName,
          description: `Standardize ${prefix} command execution and output filtering.`,
          samples: [`Run ${prefix} cleanly and summarize relevant output/errors.`],
          tools: ["Bash/exec"],
        }),
      };
    });

  return {
    analyzedPrompts: allPrompts.length,
    promptClusters: promptClusters.slice(0, 8),
    commandPatterns,
  };
}
