import type { CollectedHarnessData } from "../adapters/index.js";
import type {
  ModelRoutingReport,
  OffloadBucket,
  OffloadCandidate,
  SessionRecord,
} from "../types.js";
import {
  classifyModelTier,
  estimateCostUsd,
  estimateTierCostUsd,
} from "../utils/tokens.js";

const COMPLEX_KEYWORDS =
  /\b(architect|refactor|design|debug|investigate|migrate|concurrent|race|security)\b|重构|架构|排查|并发|设计|迁移/i;
const SIMPLE_KEYWORDS =
  /\b(summarize|summary|translate|format|rename|explain|check|status|list)\b|总结|翻译|格式化|查一下|解释|列出|看看/i;

function isEditTool(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === "edit" ||
    n === "write" ||
    n === "multiedit" ||
    n === "edit_file" ||
    n === "write_file" ||
    n === "replace_file_content" ||
    n === "multi_replace_file_content"
  );
}

function isCommandTool(name: string): boolean {
  const n = name.toLowerCase();
  return n === "bash" || n === "exec" || n === "run_command" || n === "shell";
}

export function scoreSessionComplexity(s: SessionRecord): {
  score: number;
  editCount: number;
  commandCount: number;
  bucket: OffloadBucket;
} {
  let score = 0;

  if (s.turnCount <= 3) score += 5;
  else if (s.turnCount <= 10) score += 15;
  else score += 30;

  const editCount = s.toolCalls.filter((t) => isEditTool(t.name)).length;
  const commandCount = s.toolCalls.filter((t) => isCommandTool(t.name)).length;

  if (editCount === 0) score += 0;
  else if (editCount <= 2) score += 12;
  else if (editCount <= 8) score += 22;
  else score += 30;

  const tcCount = s.toolCalls.length;
  if (tcCount <= 3) score += 5;
  else if (tcCount <= 12) score += 15;
  else score += 25;

  const combinedPrompts = s.userPrompts.map((p) => p.text).join(" ");
  if (COMPLEX_KEYWORDS.test(combinedPrompts)) score += 15;
  if (SIMPLE_KEYWORDS.test(combinedPrompts)) score -= 10;

  score = Math.max(0, Math.min(100, score));

  let bucket: OffloadBucket = "read-only-qa";
  if (SIMPLE_KEYWORDS.test(combinedPrompts) && editCount === 0) {
    bucket = "summary-docs";
  } else if (editCount === 0 && commandCount > 0) {
    bucket = "quick-ops";
  } else if (editCount > 0 && editCount <= 2) {
    bucket = "small-single-edit";
  } else {
    bucket = "read-only-qa";
  }

  return { score, editCount, commandCount, bucket };
}

export function analyzeModelRouting(
  data: CollectedHarnessData,
  windowDays: number
): ModelRoutingReport {
  const allSessions: SessionRecord[] = [
    ...data.adapters.claude.sessions,
    ...data.adapters.codex.sessions,
    ...data.adapters.antigravity.sessions,
  ];

  let flagshipSessionsCount = 0;
  let xhighSessionsCount = 0;
  const candidates: OffloadCandidate[] = [];
  const bucketAgg = new Map<
    OffloadBucket,
    { count: number; totalTokens: number; estimatedSavingsUsd: number }
  >();

  for (const s of allSessions) {
    if (s.usage.totalTokens === 0) continue;
    const tier = classifyModelTier(s.primaryModel, s.effort);
    if (tier === "flagship") flagshipSessionsCount++;
    if (s.effort === "xhigh" || s.effort === "high") xhighSessionsCount++;

    if (tier !== "flagship") continue;

    const { score, editCount, bucket } = scoreSessionComplexity(s);
    if (score > 30) continue;

    const currentCostUsd = estimateCostUsd(
      s.primaryModel,
      s.usage,
      s.effort
    ).costUsd;
    const targetTier = bucket === "small-single-edit" ? "mid" : "light";
    const projectedCostUsd = estimateTierCostUsd(targetTier, s.usage);
    const estimatedSavingsUsd = Math.max(0, currentCostUsd - projectedCostUsd);

    candidates.push({
      sessionId: s.id,
      agent: s.agent,
      title: s.title || s.id,
      model: s.primaryModel || "flagship",
      effort: s.effort,
      turnCount: s.turnCount,
      editCount,
      toolCallCount: s.toolCalls.length,
      complexityScore: score,
      bucket,
      currentCostUsd,
      projectedCostUsd,
      estimatedSavingsUsd,
      totalTokens: s.usage.totalTokens,
    });

    const b = bucketAgg.get(bucket) ?? {
      count: 0,
      totalTokens: 0,
      estimatedSavingsUsd: 0,
    };
    b.count++;
    b.totalTokens += s.usage.totalTokens;
    b.estimatedSavingsUsd += estimatedSavingsUsd;
    bucketAgg.set(bucket, b);
  }

  candidates.sort((a, b) => b.estimatedSavingsUsd - a.estimatedSavingsUsd);
  const windowSavings = candidates.reduce((a, c) => a + c.estimatedSavingsUsd, 0);
  const scaleToMonth = windowDays > 0 ? 30 / windowDays : 1;

  return {
    totalSessionsEvaluated: allSessions.length,
    flagshipSessionsCount,
    xhighSessionsCount,
    offloadCandidatesCount: candidates.length,
    offloadableShare:
      flagshipSessionsCount > 0 ? candidates.length / flagshipSessionsCount : 0,
    estimatedMonthlySavingsUsd: windowSavings * scaleToMonth,
    byBucket: [...bucketAgg.entries()]
      .map(([bucket, v]) => ({ bucket, ...v }))
      .sort((a, b) => b.estimatedSavingsUsd - a.estimatedSavingsUsd),
    topCandidates: candidates.slice(0, 12),
  };
}
