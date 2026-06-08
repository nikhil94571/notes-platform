/* ============================================================
   CONFIG — environment-driven settings + model pricing.
   ============================================================ */

import type { AnswerMode } from "./types.js";

export interface Config {
  port: number;
  provider: "anthropic" | "mock";
  model: string;
  anthropicApiKey: string | undefined;
  /** Max sections to send to the model per query. */
  retrieveTopK: number;
  defaultMode: AnswerMode;
}

export function loadConfig(): Config {
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  const requested = (process.env.ANSWER_PROVIDER || "").toLowerCase();
  // Default to the real provider when a key exists, otherwise the mock.
  const provider: "anthropic" | "mock" =
    requested === "mock" ? "mock" : requested === "anthropic" ? "anthropic" : hasKey ? "anthropic" : "mock";

  return {
    port: parseInt(process.env.PORT || "8787", 10),
    provider,
    model: process.env.ANSWER_MODEL || "claude-opus-4-8",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    retrieveTopK: parseInt(process.env.RETRIEVE_TOP_K || "6", 10),
    defaultMode: (process.env.DEFAULT_MODE as AnswerMode) || "full",
  };
}

/** USD per 1M tokens, by model id. Used for per-message cost estimates. */
export const PRICING: Record<string, { input: number; output: number }> = {
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

/** Estimate USD cost for a single message given a usage block. */
export function estimateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
): number {
  const p = PRICING[model] || PRICING["claude-opus-4-8"]!;
  // Cache reads ~0.1x input price; cache writes ~1.25x input price.
  const inputCost = (inputTokens / 1_000_000) * p.input;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * p.input * 0.1;
  const cacheWriteCost = (cacheWriteTokens / 1_000_000) * p.input * 1.25;
  const outputCost = (outputTokens / 1_000_000) * p.output;
  return inputCost + cacheReadCost + cacheWriteCost + outputCost;
}
