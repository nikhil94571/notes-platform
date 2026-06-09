/* ============================================================
   RERANK — an agentic LLM reranking stage between retrieval and
   answering. Retrieval pulls a WIDER candidate pool (cheap, recall-
   oriented); the reranker uses an LLM to judge each candidate's
   relevance to the question by MEANING (not keyword overlap), then
   reorders + truncates to the answer's top-K.

   Safety: the LLM reranker FAILS OPEN. Any API/parsing failure
   returns the original top-K unchanged and warns to stderr — the
   reranker is a precision augment, never a dependency. It NEVER throws.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import { estimateCost } from "../config.js";
import type { RetrievedSection } from "../types.js";

/** Highest relevance score on the LLM's rating scale (0..SCALE_MAX). */
const SCALE_MAX = 5;

/** A reranking stage: take a candidate pool, return a reordered selection.
 *  `topK` is the FLOOR (always return at least this many, when available);
 *  `maxK` is the CAP. The selection grows past the floor only to include
 *  additional top-tier (max-score) candidates, so a question with many equally
 *  strong sources gets more context, while a narrow one stays lean. */
export interface Reranker {
  readonly name: string;
  rerank(
    query: string,
    candidates: RetrievedSection[],
    opts: { topK: number; maxK?: number },
  ): Promise<RetrievedSection[]>;
}

/** Compact display label for a candidate: "W{week}·C{cloNum}" when both
 *  exist, else the section's own label. Kept local so this module doesn't
 *  depend on the answer layer. */
function candidateLabel(r: RetrievedSection): string {
  const { file, section } = r;
  if (file.week !== null && section.cloNum !== null) {
    return `W${file.week}·C${section.cloNum}`;
  }
  return section.label;
}

/** A ~300-char, single-lined snippet of the section body — cheap context. */
function snippet(md: string, max = 300): string {
  const oneLine = md.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max) : oneLine;
}

const SYSTEM_PROMPT =
  "You are a retrieval reranker. Given a student's question and candidate note sections, " +
  "score each candidate's relevance to answering the question on a 0-5 scale: " +
  "5=directly and fully answers, 4=strongly relevant, 3=relevant, 2=partially relevant, " +
  "1=tangential, 0=irrelevant. Use the full range to discriminate — reserve 5 for sections " +
  "that genuinely belong in the answer. Judge by meaning, not keyword overlap.";

/** One parsed ranking entry from the model's tool call. */
interface Ranking {
  id: string;
  relevance: number;
  reason: string;
}

/** Tool the model is forced to call, giving us reliable structured output. */
const RANKING_TOOL: Anthropic.Tool = {
  name: "submit_ranking",
  description: "Submit relevance scores for each candidate note section.",
  input_schema: {
    type: "object",
    properties: {
      rankings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "The candidate id." },
            relevance: {
              type: "integer",
              description:
                "0=irrelevant, 1=tangential, 2=partial, 3=relevant, 4=strong, 5=directly answers (use the full 0-5 range).",
            },
            reason: { type: "string", description: "One short clause on why." },
          },
          required: ["id", "relevance", "reason"],
        },
      },
    },
    required: ["rankings"],
  },
};

/** Apply a relevance map to candidates: drop relevance 0, sort by relevance
 *  desc (stable — ties keep original hybrid order), place unranked candidates
 *  after ranked ones, then keep a DYNAMIC count. Each kept section's `.score`
 *  is set to its rerank relevance so the UI/debug can show it.
 *
 *  Count: always keep at least `topK` (the floor). Then extend past the floor
 *  to include every additional candidate scoring the top tier (`>= scaleMax`),
 *  up to `maxK` (the cap). So a question with 10 equally-strong sources keeps
 *  all 10 (capped), while a narrow one keeps exactly the floor. With no opts
 *  (maxK omitted) it behaves as a plain truncate-to-topK.
 *
 *  Exported for tests and shared with the LLM path. */
export function applyRanking(
  candidates: RetrievedSection[],
  relevanceById: Map<string, number>,
  topK: number,
  opts?: { maxK?: number; scaleMax?: number },
): RetrievedSection[] {
  const ranked: Array<{ r: RetrievedSection; order: number; relevance: number }> = [];
  const unranked: Array<{ r: RetrievedSection; order: number }> = [];

  candidates.forEach((r, order) => {
    const rel = relevanceById.get(r.section.id);
    if (rel === undefined) {
      unranked.push({ r, order });
    } else if (rel > 0) {
      // relevance 0 → dropped entirely.
      ranked.push({ r, order, relevance: rel });
    }
  });

  // Stable sort by relevance desc; ties broken by original hybrid order.
  ranked.sort((a, b) => b.relevance - a.relevance || a.order - b.order);

  const out: RetrievedSection[] = [
    ...ranked.map(({ r, relevance }) => ({ ...r, score: relevance })),
    // Unranked (model omitted them) go after the ranked, before truncation,
    // keeping their original score so they're distinguishable.
    ...unranked.map(({ r }) => r),
  ];

  const maxK = opts?.maxK ?? topK;
  const scaleMax = opts?.scaleMax ?? Infinity;
  // How many top-tier (max-score) sections are there? Extend the floor to keep
  // them all (capped at maxK), so all the genuinely-strong sources reach the answer.
  const topTier = ranked.filter((x) => x.relevance >= scaleMax).length;
  const keepN = Math.min(Math.max(topK, topTier), maxK);
  return out.slice(0, keepN);
}

/** LLM reranker. Forces a `submit_ranking` tool call on Claude (Haiku by
 *  default) with thinking disabled for speed/cost, parses the structured
 *  output, and reorders. FAILS OPEN on any error. */
export class LLMReranker implements Reranker {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-haiku-4-5";
  }

  async rerank(
    query: string,
    candidates: RetrievedSection[],
    opts: { topK: number; maxK?: number },
  ): Promise<RetrievedSection[]> {
    if (candidates.length === 0) return [];

    try {
      const response = await this.call(query, candidates);
      const rankings = this.parse(response);
      if (rankings === null) return this.failOpen(candidates, opts.topK, "no tool call returned");

      const relevanceById = new Map<string, number>();
      for (const rk of rankings) {
        // Only honour ids we actually sent; clamp relevance to 0..SCALE_MAX.
        if (candidates.some((c) => c.section.id === rk.id)) {
          relevanceById.set(rk.id, Math.max(0, Math.min(SCALE_MAX, Math.round(rk.relevance))));
        }
      }
      // Dynamic count: floor topK, extend to all top-tier (5/5) sections up to maxK.
      return applyRanking(candidates, relevanceById, opts.topK, {
        maxK: opts.maxK,
        scaleMax: SCALE_MAX,
      });
    } catch (err) {
      return this.failOpen(candidates, opts.topK, err instanceof Error ? err.message : String(err));
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(
    query: string,
    candidates: RetrievedSection[],
  ): Promise<Anthropic.Message> {
    const list = candidates
      .map((r) => {
        const label = candidateLabel(r);
        return `[${r.section.id}] (${label}) ${r.section.title}\n${snippet(r.section.md)}`;
      })
      .join("\n\n");

    return this.client.messages.create({
      model: this.model,
      // One ranking row (id + relevance + short reason) runs ~60-70 output
      // tokens; a 16-candidate pool needs ~1.2K, so 600 would truncate the
      // tool JSON and force a fail-open every time. 1500 covers the default
      // pool with headroom while staying cheap.
      max_tokens: 1500,
      // Disable thinking to stay fast + cheap; no temperature.
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [RANKING_TOOL],
      tool_choice: { type: "tool", name: "submit_ranking" },
      messages: [
        {
          role: "user",
          content: `Question: ${query}\n\nCandidates:\n${list}`,
        },
      ],
    });
  }

  /** Pull the `rankings` array out of the forced tool_use block.
   *  Returns null if there is no usable tool call. */
  private parse(response: Anthropic.Message): Ranking[] | null {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_ranking") continue;
      const input = block.input as { rankings?: unknown };
      if (!Array.isArray(input.rankings)) return null;
      const out: Ranking[] = [];
      for (const raw of input.rankings) {
        if (raw && typeof raw === "object") {
          const o = raw as Record<string, unknown>;
          if (typeof o.id === "string" && typeof o.relevance === "number") {
            out.push({
              id: o.id,
              relevance: o.relevance,
              reason: typeof o.reason === "string" ? o.reason : "",
            });
          }
        }
      }
      return out;
    }
    return null;
  }

  /** Fail open: warn and return the original top-K unchanged. */
  private failOpen(candidates: RetrievedSection[], topK: number, why: string): RetrievedSection[] {
    console.warn(`LLMReranker: failing open (${why}); returning unranked top-${topK}.`);
    return candidates.slice(0, topK);
  }

  /** Estimate the USD cost of a rerank call from a usage block. Exposed so
   *  callers (e.g. a smoke script) can report it. */
  cost(usage: Anthropic.Usage): number {
    return estimateCost(this.model, usage.input_tokens, usage.output_tokens);
  }
}

/** Deterministic, network-free reranker: rank by keyword-overlap count
 *  between query tokens and each candidate's `title + md`, then by original
 *  order. Used for tests and whenever no API key is available. */
export class MockReranker implements Reranker {
  readonly name = "mock";

  async rerank(
    query: string,
    candidates: RetrievedSection[],
    opts: { topK: number; maxK?: number },
  ): Promise<RetrievedSection[]> {
    const queryTokens = tokenize(query);
    const scored = candidates.map((r, order) => {
      const hay = new Set(tokenize(`${r.section.title} ${r.section.md}`));
      let overlap = 0;
      for (const t of queryTokens) if (hay.has(t)) overlap++;
      return { r, order, overlap };
    });
    // Sort by overlap desc, ties by original order (stable + transparent).
    scored.sort((a, b) => b.overlap - a.overlap || a.order - b.order);
    return scored.slice(0, opts.topK).map(({ r, overlap }) => ({ ...r, score: overlap }));
  }
}

/** Passthrough reranker: returns the original top-K unchanged. Used when
 *  reranking is disabled, so callers can wire one interface unconditionally. */
export class NoopReranker implements Reranker {
  readonly name = "noop";
  async rerank(
    _query: string,
    candidates: RetrievedSection[],
    opts: { topK: number; maxK?: number },
  ): Promise<RetrievedSection[]> {
    return candidates.slice(0, opts.topK);
  }
}

/** Lowercase alphanumeric word tokens (≥2 chars). Local, dependency-free. */
function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length >= 2);
}

/** Build the configured reranker. Returns a NoopReranker when disabled, a
 *  MockReranker for the mock provider, and an LLMReranker for anthropic
 *  (throwing clearly if enabled+anthropic but no apiKey). */
export function createReranker(cfg: {
  enabled: boolean;
  provider: "anthropic" | "mock";
  apiKey?: string;
  model: string;
}): Reranker {
  if (!cfg.enabled) return new NoopReranker();
  if (cfg.provider === "mock") return new MockReranker();
  if (!cfg.apiKey) {
    throw new Error(
      "LLMReranker requires an API key (set ANTHROPIC_API_KEY, use the mock reranker, or set RERANK=off).",
    );
  }
  return new LLMReranker({ apiKey: cfg.apiKey, model: cfg.model });
}
