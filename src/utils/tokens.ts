import type { TokenUsage } from "../types.js";

const CJK_REGEX = /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/g;

export function emptyUsage(): TokenUsage {
  return {
    inputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  };
}

export function addUsage(target: TokenUsage, delta: Partial<TokenUsage>): TokenUsage {
  target.inputTokens += delta.inputTokens ?? 0;
  target.cacheWriteTokens += delta.cacheWriteTokens ?? 0;
  target.cacheReadTokens += delta.cacheReadTokens ?? 0;
  target.outputTokens += delta.outputTokens ?? 0;
  target.reasoningTokens += delta.reasoningTokens ?? 0;
  target.totalTokens += delta.totalTokens ?? 0;
  return target;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 1.4 + otherCount / 4);
}

export function estimateBytesTokens(bytes: number): number {
  if (bytes <= 0) return 0;
  return Math.ceil(bytes / 3.8);
}

export type ModelTier = "flagship" | "mid" | "light";

interface RateCard {
  freshInputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  outputPerM: number;
}

const TIER_RATES: Record<ModelTier, RateCard> = {
  flagship: {
    freshInputPerM: 10.0,
    cacheReadPerM: 1.0,
    cacheWritePerM: 12.5,
    outputPerM: 30.0,
  },
  mid: {
    freshInputPerM: 3.0,
    cacheReadPerM: 0.3,
    cacheWritePerM: 3.75,
    outputPerM: 15.0,
  },
  light: {
    freshInputPerM: 0.5,
    cacheReadPerM: 0.05,
    cacheWritePerM: 0.6,
    outputPerM: 2.0,
  },
};

/** Some gateways encode reasoning effort as a model-name suffix (e.g. "gemini-4-neon-xhigh"). */
export function inferEffortFromModel(model: string | undefined): string | undefined {
  const m = (model ?? "").toLowerCase().match(/[-_](xhigh|high|medium|low|minimal)$/);
  return m ? m[1] : undefined;
}

export function classifyModelTier(
  model: string | undefined,
  effort?: string
): ModelTier {
  const m = (model ?? "").toLowerCase();
  const e = (effort || inferEffortFromModel(model) || "").toLowerCase();

  if (
    /(^|[-_./])(haiku|mini|nano|flash|lite)($|[-_./0-9])/i.test(m)
  ) {
    return "light";
  }

  if (
    m.includes("opus") ||
    m.includes("fable") ||
    m.includes("gpt-5") ||
    m.includes("gpt-6") ||
    m.includes("astra") ||
    m.includes("openrouter-3o") ||
    m.includes("o1") ||
    m.includes("o3") ||
    m.includes("pro") ||
    m.includes("neon-high") ||
    e === "xhigh" ||
    e === "high"
  ) {
    return "flagship";
  }

  return "mid";
}

export function estimateCostUsd(
  model: string | undefined,
  usage: TokenUsage,
  effort?: string
): {
  costUsd: number;
  pricingSource: "exact" | "family-estimate";
  tier: ModelTier;
} {
  const tier = classifyModelTier(model, effort);
  const rates = TIER_RATES[tier];
  const m = (model ?? "").toLowerCase();

  // Refine specific well-known families slightly while keeping family-estimate honest
  let card = rates;
  let pricingSource: "exact" | "family-estimate" = "family-estimate";
  if (m.includes("opus")) {
    card = { freshInputPerM: 15, cacheReadPerM: 1.5, cacheWritePerM: 18.75, outputPerM: 75 };
    pricingSource = "exact";
  } else if (m.includes("sonnet")) {
    card = { freshInputPerM: 3, cacheReadPerM: 0.3, cacheWritePerM: 3.75, outputPerM: 15 };
    pricingSource = "exact";
  } else if (m.includes("haiku")) {
    card = { freshInputPerM: 0.8, cacheReadPerM: 0.08, cacheWritePerM: 1.0, outputPerM: 4 };
    pricingSource = "exact";
  } else if (m.includes("flash-lite") || m.includes("flash_lite")) {
    card = { freshInputPerM: 0.1, cacheReadPerM: 0.01, cacheWritePerM: 0.125, outputPerM: 0.4 };
    pricingSource = "exact";
  } else if (m.includes("flash")) {
    card = { freshInputPerM: 0.3, cacheReadPerM: 0.03, cacheWritePerM: 0.375, outputPerM: 2.5 };
    pricingSource = "exact";
  }

  const costUsd =
    (usage.inputTokens * card.freshInputPerM +
      usage.cacheReadTokens * card.cacheReadPerM +
      usage.cacheWriteTokens * card.cacheWritePerM +
      usage.outputTokens * card.outputPerM) /
    1_000_000;

  return { costUsd, pricingSource, tier };
}

export function estimateTierCostUsd(tier: ModelTier, usage: TokenUsage): number {
  const card = TIER_RATES[tier];
  return (
    (usage.inputTokens * card.freshInputPerM +
      usage.cacheReadTokens * card.cacheReadPerM +
      usage.cacheWriteTokens * card.cacheWritePerM +
      usage.outputTokens * card.outputPerM) /
    1_000_000
  );
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

export function formatUsd(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n >= 1000) return `$${n.toFixed(0)}`;
  return `$${n.toFixed(2)}`;
}

export function formatPercent(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return "N/A";
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
