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
  // --- Embedding / vector-retrieval layer ---
  /** Which embedding backend to use. "openai" needs OPENAI_API_KEY. */
  embeddingProvider: "openai" | "mock";
  /** OpenAI embedding model id (1536-dim for text-embedding-3-small). */
  embeddingModel: string;
  /** Embedding dimensionality (provider-defined; null = use provider default). */
  embeddingDims: number | null;
  /** OpenAI key for embeddings (separate from the answer key). */
  openaiApiKey: string | undefined;
  /** Retrieval strategy: hybrid (lexical+vector) or lexical-only. */
  retriever: "hybrid" | "lexical";
  // --- Agentic LLM reranking layer ---
  /** Whether to LLM-rerank a wide candidate pool down to retrieveTopK.
   *  Default ON when the answer provider is "anthropic" and a key exists;
   *  RERANK=off forces off, RERANK=on forces on. */
  rerank: boolean;
  /** Claude model used for reranking (env RERANK_MODEL). */
  rerankModel: string;
  /** Wide pool size pulled from retrieval before reranking (env RERANK_CANDIDATES). */
  rerankCandidates: number;
  /** Cap on how many sections the reranker may keep (env RERANK_MAX_K). The
   *  floor is retrieveTopK; the reranker grows toward this cap to include all
   *  top-tier (5/5) sections when a question has many strong sources. */
  rerankMaxK: number;
  // --- Strict-review (verification) layer ---
  /** Cheaper Claude model used for the strict-review pass (env REVIEW_MODEL).
   *  There is no global on/off — review runs per-request via the `review` flag. */
  reviewModel: string;
  /** Provider for the reviewer, mirroring the answer provider: "anthropic" uses
   *  the LLM reviewer, "mock" uses the network-free MockReviewer (offline). */
  reviewProvider: "anthropic" | "mock";
  // --- Inference-classification (recalibration) layer ---
  /** Whether to run the post-answer classification pass that reclassifies
   *  blanket-flagged uncited sentences (obvious vs inference vs gk) and
   *  recomputes confidence. Default ON when answering via anthropic with a key;
   *  CLASSIFY=off forces off, CLASSIFY=on forces on (even mock). */
  classify: boolean;
  /** Cheap Claude model used for the classification pass (env CLASSIFY_MODEL). */
  classifyModel: string;
  /** Provider for the classifier, mirroring the answer provider: mock answers ⇒
   *  mock classifier (network-free). */
  classifyProvider: "anthropic" | "mock";
  // --- Multi-question decomposition layer ---
  /** Whether to detect multi-part prompts, split them into per-question search
   *  queries, retrieve+rerank for each, and union the results. Default ON when
   *  answering via anthropic with a key; DECOMPOSE=off forces off, on forces on. */
  decompose: boolean;
  /** Claude model used for query decomposition (env DECOMPOSE_MODEL). */
  decomposeModel: string;
  /** Provider for the decomposer, mirroring the answer provider: anthropic uses
   *  the LLM decomposer, mock uses the network-free MockDecomposer (offline). */
  decomposeProvider: "anthropic" | "mock";
  /** Multi-path: how many sections to keep per subquery before merging (env MULTI_PER_QUERY). */
  multiPerQuery: number;
  /** Multi-path: cap on the unioned section count across all subqueries (env MULTI_MAX_TOTAL). */
  multiMaxTotal: number;
}

export function loadConfig(): Config {
  const hasKey = !!process.env.ANTHROPIC_API_KEY;
  const requested = (process.env.ANSWER_PROVIDER || "").toLowerCase();
  // Default to the real provider when a key exists, otherwise the mock.
  const provider: "anthropic" | "mock" =
    requested === "mock" ? "mock" : requested === "anthropic" ? "anthropic" : hasKey ? "anthropic" : "mock";

  // Embeddings: auto = openai when OPENAI_API_KEY is set, else mock.
  const openaiApiKey = process.env.OPENAI_API_KEY;
  const hasOpenAI = !!openaiApiKey;
  const embRequested = (process.env.EMBEDDING_PROVIDER || "").toLowerCase();
  const embeddingProvider: "openai" | "mock" =
    embRequested === "mock"
      ? "mock"
      : embRequested === "openai"
        ? hasOpenAI
          ? "openai"
          : "mock" // requested openai but no key → fall back to mock
        : hasOpenAI
          ? "openai"
          : "mock";

  const embDimsRaw = process.env.EMBEDDING_DIMS;
  const embeddingDims = embDimsRaw ? parseInt(embDimsRaw, 10) : null;

  // Hybrid retrieval is the default whenever embeddings are available
  // (real openai key OR the network-free mock); lexical-only otherwise or if
  // explicitly forced via RETRIEVER=lexical.
  const retrieverRequested = (process.env.RETRIEVER || "").toLowerCase();
  const embeddingsAvailable = embeddingProvider === "mock" || hasOpenAI;
  const retriever: "hybrid" | "lexical" =
    retrieverRequested === "lexical"
      ? "lexical"
      : retrieverRequested === "hybrid"
        ? "hybrid"
        : embeddingsAvailable
          ? "hybrid"
          : "lexical";

  // Reranking: default ON when answering via anthropic with a key; RERANK=off
  // forces off, RERANK=on forces on (even mock — uses the mock reranker).
  const rerankRequested = (process.env.RERANK || "").toLowerCase();
  const rerank: boolean =
    rerankRequested === "off"
      ? false
      : rerankRequested === "on"
        ? true
        : provider === "anthropic" && hasKey;

  // Classification: default ON when answering via anthropic with a key;
  // CLASSIFY=off forces off, CLASSIFY=on forces on (even mock — uses the mock
  // classifier so the offline path stays network-free).
  const classifyRequested = (process.env.CLASSIFY || "").toLowerCase();
  const classify: boolean =
    classifyRequested === "off"
      ? false
      : classifyRequested === "on"
        ? true
        : provider === "anthropic" && hasKey;

  // Decomposition: default ON when answering via anthropic with a key;
  // DECOMPOSE=off forces off, DECOMPOSE=on forces on (even mock — uses the mock
  // decomposer so the offline path stays network-free).
  const decomposeRequested = (process.env.DECOMPOSE || "").toLowerCase();
  const decompose: boolean =
    decomposeRequested === "off"
      ? false
      : decomposeRequested === "on"
        ? true
        : provider === "anthropic" && hasKey;

  return {
    port: parseInt(process.env.PORT || "8787", 10),
    provider,
    model: process.env.ANSWER_MODEL || "claude-opus-4-8",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    retrieveTopK: parseInt(process.env.RETRIEVE_TOP_K || "6", 10),
    defaultMode: (process.env.DEFAULT_MODE as AnswerMode) || "full",
    embeddingProvider,
    embeddingModel: process.env.EMBEDDING_MODEL || "text-embedding-3-small",
    embeddingDims,
    openaiApiKey,
    retriever,
    rerank,
    rerankModel: process.env.RERANK_MODEL || "claude-haiku-4-5",
    rerankCandidates: parseInt(process.env.RERANK_CANDIDATES || "16", 10),
    rerankMaxK: parseInt(process.env.RERANK_MAX_K || "12", 10),
    reviewModel: process.env.REVIEW_MODEL || "claude-sonnet-4-6",
    // Mirror the answer provider: mock answers ⇒ mock reviewer (network-free).
    reviewProvider: provider,
    classify,
    // Sonnet, not Haiku: this is a nuanced per-sentence judgment (is an uncited
    // fragment grounded in the notes? is a cited sentence an application leap?).
    // Haiku over-flags connective fragments; Sonnet handles it cleanly.
    classifyModel: process.env.CLASSIFY_MODEL || "claude-sonnet-4-6",
    // Mirror the answer provider: mock answers ⇒ mock classifier (network-free).
    classifyProvider: provider,
    decompose,
    decomposeModel: process.env.DECOMPOSE_MODEL || "claude-haiku-4-5",
    // Mirror the answer provider: mock answers ⇒ mock decomposer (network-free).
    decomposeProvider: provider,
    multiPerQuery: parseInt(process.env.MULTI_PER_QUERY || "5", 10),
    multiMaxTotal: parseInt(process.env.MULTI_MAX_TOTAL || "24", 10),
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
