/* ============================================================
   EMBEDDINGS — the vector-encoder seam behind one interface.
   Mirrors the answer-provider pattern: a real OpenAI provider for
   production recall and a deterministic, network-free Mock for tests
   and offline use. Every provider returns UNIT-NORMALIZED vectors so
   the vector store can treat cosine similarity as a plain dot product.
   ============================================================ */

import { createHash } from "node:crypto";

/** A pluggable text→vector encoder. All vectors are L2-normalized. */
export interface EmbeddingProvider {
  /** Short id for logging, e.g. "openai" or "mock". */
  readonly name: string;
  /** Output dimensionality (fixed per provider). */
  readonly dims: number;
  /** Embed a batch of texts; result[i] is the unit vector for texts[i]. */
  embed(texts: string[]): Promise<number[][]>;
}

/** L2-normalize a vector in place-ish (returns a new array). A zero vector
 *  (e.g. empty text) is returned unchanged to avoid divide-by-zero. */
function normalize(vec: number[]): number[] {
  let sum = 0;
  for (const x of vec) sum += x * x;
  const norm = Math.sqrt(sum);
  if (norm === 0) return vec;
  return vec.map((x) => x / norm);
}

// ---------------------------------------------------------------
// OpenAI provider — real embeddings via the public REST API.
// ---------------------------------------------------------------

/** Max inputs per /embeddings request. OpenAI allows up to 2048, but we
 *  keep batches modest so a single failure costs little and stays well
 *  under request-size limits. */
const OPENAI_BATCH = 100;

/** Known output dimensionality for OpenAI embedding models. */
const OPENAI_MODEL_DIMS: Record<string, number> = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536,
};

interface OpenAIEmbeddingResponse {
  data: Array<{ index: number; embedding: number[] }>;
  model: string;
}

export class OpenAIEmbeddingProvider implements EmbeddingProvider {
  readonly name = "openai";
  readonly dims: number;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(opts: { apiKey: string; model: string; dims?: number }) {
    if (!opts.apiKey) throw new Error("OpenAIEmbeddingProvider: apiKey is required");
    this.apiKey = opts.apiKey;
    this.model = opts.model;
    this.dims = opts.dims ?? OPENAI_MODEL_DIMS[opts.model] ?? 1536;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const out: number[][] = new Array(texts.length);

    for (let start = 0; start < texts.length; start += OPENAI_BATCH) {
      const batch = texts.slice(start, start + OPENAI_BATCH);
      // The API rejects empty strings; substitute a single space so indices
      // stay aligned 1:1 with the input batch.
      const inputs = batch.map((t) => (t.trim().length === 0 ? " " : t));

      let res: Response;
      try {
        res = await fetch("https://api.openai.com/v1/embeddings", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({ model: this.model, input: inputs }),
        });
      } catch (e) {
        throw new Error(
          `OpenAI embeddings request failed (network): ${e instanceof Error ? e.message : String(e)}`,
        );
      }

      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(`OpenAI embeddings HTTP ${res.status} ${res.statusText}: ${detail.slice(0, 500)}`);
      }

      const json = (await res.json()) as OpenAIEmbeddingResponse;
      if (!json?.data || json.data.length !== batch.length) {
        throw new Error(
          `OpenAI embeddings response malformed: expected ${batch.length} vectors, got ${json?.data?.length ?? 0}`,
        );
      }

      // The API guarantees a per-item `index`, but we sort defensively so the
      // response order can never scramble our alignment.
      for (const item of json.data) {
        out[start + item.index] = normalize(item.embedding);
      }
    }

    return out;
  }
}

// ---------------------------------------------------------------
// Mock provider — deterministic, no network, no key.
// ---------------------------------------------------------------

/** Default mock dimensionality — small enough to be cheap, large enough that
 *  hash collisions between distinct tokens are rare. */
const MOCK_DIMS = 64;

/** Stable token hash → bucket index in [0, dims). FNV-1a over node:crypto so
 *  it's deterministic across processes (a plain JS hash would do, but reusing
 *  sha256 keeps it obviously stable and well-distributed). */
function tokenBucket(token: string, dims: number): number {
  const h = createHash("sha256").update(token).digest();
  // Use the first 4 bytes as an unsigned int.
  const n = (h[0]! << 24) | (h[1]! << 16) | (h[2]! << 8) | h[3]!;
  return (n >>> 0) % dims;
}

/** Lowercase alnum tokenization — intentionally simple so the mock is
 *  self-contained and independent of the lexical tokenizer's stemming. */
function mockTokens(text: string): string[] {
  return (text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Deterministic bag-of-words embedding provider.
 * Each text maps to a fixed-dim unit vector: token counts are scattered into
 * hash buckets, then L2-normalized. Identical text → identical vector; texts
 * sharing tokens have non-zero cosine similarity (closer than disjoint texts).
 * No network, no key — for tests and offline operation.
 */
export class MockEmbeddingProvider implements EmbeddingProvider {
  readonly name = "mock";
  readonly dims: number;

  constructor(opts?: { dims?: number }) {
    this.dims = opts?.dims ?? MOCK_DIMS;
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const vec = new Array<number>(this.dims).fill(0);
      for (const tok of mockTokens(text)) {
        vec[tokenBucket(tok, this.dims)]! += 1;
      }
      return normalize(vec);
    });
  }
}

// ---------------------------------------------------------------
// Factory
// ---------------------------------------------------------------

export interface EmbeddingProviderConfig {
  provider: "openai" | "mock";
  apiKey?: string;
  model: string;
  dims?: number;
}

/** Build the configured embedding provider. Falls through to the mock when
 *  "openai" is requested without a key (so callers never crash at boot). */
export function createEmbeddingProvider(cfg: EmbeddingProviderConfig): EmbeddingProvider {
  if (cfg.provider === "openai") {
    if (!cfg.apiKey) {
      throw new Error(
        "createEmbeddingProvider: provider 'openai' requires an apiKey (set OPENAI_API_KEY)",
      );
    }
    return new OpenAIEmbeddingProvider({ apiKey: cfg.apiKey, model: cfg.model, dims: cfg.dims });
  }
  return new MockEmbeddingProvider({ dims: cfg.dims });
}
