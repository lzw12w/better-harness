import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyModelTier,
  emptyUsage,
  estimateBytesTokens,
  estimateCostUsd,
  estimateTokens,
  formatBytes,
  formatPercent,
  formatTokens,
  formatUsd,
} from "../src/utils/tokens.js";

test("estimateTokens handles English and CJK text", () => {
  const en = estimateTokens("hello world test string");
  assert.ok(en >= 5 && en <= 8);

  const cjk = estimateTokens("请帮我分析最近三十天本地的消耗情况");
  assert.ok(cjk >= 18);

  assert.equal(estimateTokens(""), 0);
  assert.equal(estimateBytesTokens(380), 100);
});

test("classifyModelTier & estimateCostUsd handle tiers and effort", () => {
  assert.equal(classifyModelTier("claude-opus-4-6"), "flagship");
  assert.equal(classifyModelTier("claude-sonnet-4-5"), "mid");
  assert.equal(classifyModelTier("claude-haiku-4-5"), "light");
  assert.equal(classifyModelTier("gemini-4-neon-high"), "flagship");
  assert.equal(classifyModelTier("gemini-4-flash"), "light");
  assert.equal(classifyModelTier("gpt-6.3-astra", "xhigh"), "flagship");
  assert.equal(classifyModelTier("custom-model", "xhigh"), "flagship");

  const usage = {
    ...emptyUsage(),
    inputTokens: 1_000_000,
    cacheReadTokens: 2_000_000,
    outputTokens: 100_000,
    totalTokens: 3_100_000,
  };
  const opus = estimateCostUsd("claude-opus-4-6", usage);
  const haiku = estimateCostUsd("claude-haiku-4-5", usage);
  assert.ok(opus.costUsd > haiku.costUsd * 10);
});

test("formatters render clean values", () => {
  assert.equal(formatTokens(1500), "1.5K");
  assert.equal(formatTokens(2_500_000), "2.50M");
  assert.equal(formatUsd(0.0025), "$0.0025");
  assert.equal(formatUsd(12.345), "$12.35");
  assert.equal(formatPercent(0.876), "87.6%");
  assert.equal(formatPercent(null), "N/A");
  assert.equal(formatBytes(2048), "2.0 KB");
});
