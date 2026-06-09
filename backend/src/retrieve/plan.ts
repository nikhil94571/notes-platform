/* ============================================================
   QUERY-PLAN — multi-question decomposition for retrieval.

   The problem: when a user pastes several exam questions in one
   message, a single retrieval embeds them together, dilutes each
   topic, and misses the sections that answer individual questions.

   The fix: detect multi-part prompts, split them into per-question
   search queries (via an LLM, with a deterministic offline fallback),
   retrieve+rerank for EACH subquery, then union the results so every
   question gets its own representation in the pool.

   Safety: the LLMDecomposer FAILS OPEN — any API/parsing failure
   returns [question] (i.e. the single-path behaviour) and warns to
   stderr. It NEVER throws. Mirrors retrieve/rerank.ts + answer/review.ts.

   Purity: planRetrieve only ever touches its injected `deps`, so the
   same orchestrator serves both the server and the CLI, and tests can
   inject fakes with no network.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import type { RetrievedSection } from "../types.js";
import type { Reranker } from "./rerank.js";

/** Hard cap on how many subqueries a decomposition may yield. */
const MAX_QUERIES = 8;

/** Cheap, conservative heuristic: does this message look like several
 *  distinct questions rather than one? A normal single question is false.
 *
 *  True when ANY of:
 *    - ≥2 question marks, OR
 *    - ≥2 `Question N` markers, OR
 *    - ≥2 `Part A`..`Part D` markers, OR
 *    - it's long (multi-sentence) with ≥2 sentences ending in `?`.
 *
 *  Conservative by design: false positives cost extra LLM/retrieval work
 *  per query, so we only fire when the structure is genuinely multi-part. */
export function isMultiPart(question: string): boolean {
  const q = question.trim();
  if (q.length === 0) return false;

  // ≥2 question marks anywhere → almost always several asks.
  const questionMarks = (q.match(/\?/g) ?? []).length;
  if (questionMarks >= 2) return true;

  // ≥2 explicit "Question N" markers (e.g. "Question 4 … Question 5 …").
  const questionN = (q.match(/question\s*\d/gi) ?? []).length;
  if (questionN >= 2) return true;

  // ≥2 "Part A".."Part D" markers.
  const partAD = (q.match(/\bpart\s*[a-d]\b/gi) ?? []).length;
  if (partAD >= 2) return true;

  // Long + multiple interrogative sentences: a single ? in a short prompt is
  // a normal question, but several sentences each ending in ? is multi-part.
  const sentencesEndingInQ = (q.match(/[^.?!\n]*\?/g) ?? []).filter(
    (s) => s.trim().length > 0,
  ).length;
  if (q.length > 200 && sentencesEndingInQ >= 2) return true;

  return false;
}

/** Splits a (possibly multi-part) prompt into per-question search queries. */
export interface Decomposer {
  readonly name: string;
  /** Return one concise search query per distinct thing asked. NEVER throws;
   *  on failure (or a genuinely single question) returns [question]. */
  decompose(question: string): Promise<string[]>;
}

/** Trim, drop empties, and cap at MAX_QUERIES. Shared by both decomposers. */
function cleanQueries(raw: unknown[], fallback: string): string[] {
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const t = item.trim();
      if (t.length > 0) out.push(t);
    }
    if (out.length >= MAX_QUERIES) break;
  }
  return out.length > 0 ? out : [fallback];
}

const SYSTEM_PROMPT =
  "Split the student's message into the distinct questions or topics being " +
  "asked. For each, write ONE concise search query (a few keywords / a short " +
  "phrase) capturing what to look up in their notes — not the full question " +
  "text. Return one query per distinct thing asked (up to ~8). If it is really " +
  "a single question, return one query.";

/** Tool the model is forced to call, giving us reliable structured output. */
const QUERY_TOOL: Anthropic.Tool = {
  name: "submit_queries",
  description: "Submit one concise search query per distinct question/topic asked.",
  input_schema: {
    type: "object",
    properties: {
      queries: {
        type: "array",
        items: {
          type: "string",
          description: "A concise search query (keywords / short phrase) for one distinct ask.",
        },
      },
    },
    required: ["queries"],
  },
};

/** LLM decomposer. Forces a `submit_queries` tool call on Claude (Haiku by
 *  default) with thinking disabled for speed/cost, parses the structured
 *  output. FAILS OPEN on any error → returns [question]. */
export class LLMDecomposer implements Decomposer {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model?: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-haiku-4-5";
  }

  async decompose(question: string): Promise<string[]> {
    try {
      const response = await this.call(question);
      const queries = this.parse(response);
      if (queries === null) return this.failOpen(question, "no tool call returned");
      return cleanQueries(queries, question);
    } catch (err) {
      return this.failOpen(question, err instanceof Error ? err.message : String(err));
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(question: string): Promise<Anthropic.Message> {
    return this.client.messages.create({
      model: this.model,
      // Up to ~8 short queries plus tool overhead is well under 500 tokens;
      // 600 leaves comfortable headroom without truncating the tool JSON.
      max_tokens: 600,
      // Disable thinking to stay fast + cheap; no temperature.
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [QUERY_TOOL],
      tool_choice: { type: "tool", name: "submit_queries" },
      messages: [{ role: "user", content: question }],
    });
  }

  /** Pull the `queries` array out of the forced tool_use block.
   *  Returns null if there is no usable tool call. */
  private parse(response: Anthropic.Message): unknown[] | null {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_queries") continue;
      const input = block.input as { queries?: unknown };
      if (!Array.isArray(input.queries)) return null;
      return input.queries;
    }
    return null;
  }

  /** Fail open: warn and return the single-query path. Never throws. */
  private failOpen(question: string, why: string): string[] {
    console.warn(`LLMDecomposer: failing open (${why}); using the original question as one query.`);
    return [question];
  }
}

/** Deterministic, network-free decomposer: split on `Question N` markers, else
 *  on `?`, returning the pieces. Falls back to [question] when nothing splits.
 *  Used for tests and whenever no API key is available (offline mock path). */
export class MockDecomposer implements Decomposer {
  readonly name = "mock";

  async decompose(question: string): Promise<string[]> {
    const q = question.trim();
    if (q.length === 0) return [question];

    // Prefer splitting on "Question N …" markers: each marker starts a piece
    // that runs to just before the next marker (or end of string).
    const markerSplit = this.splitOnQuestionMarkers(q);
    if (markerSplit.length >= 2) return cleanQueries(markerSplit, question);

    // Otherwise split on `?`, keeping each interrogative clause as a piece.
    const qmarkSplit = (q.match(/[^?]*\?/g) ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (qmarkSplit.length >= 2) return cleanQueries(qmarkSplit, question);

    return [question];
  }

  /** Split on `question\s*\d` markers: returns the text spanning each marker up
   *  to the next one. Empty when there are <2 markers. */
  private splitOnQuestionMarkers(q: string): string[] {
    const re = /question\s*\d/gi;
    const starts: number[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(q)) !== null) starts.push(m.index);
    if (starts.length < 2) return [];
    const pieces: string[] = [];
    for (let i = 0; i < starts.length; i++) {
      const from = starts[i]!;
      const to = i + 1 < starts.length ? starts[i + 1]! : q.length;
      const piece = q.slice(from, to).trim();
      if (piece.length > 0) pieces.push(piece);
    }
    return pieces;
  }
}

/** Build the configured decomposer. Returns a MockDecomposer for the mock
 *  provider (and when forced), an LLMDecomposer for anthropic (throwing clearly
 *  if anthropic but no apiKey). */
export function createDecomposer(cfg: {
  provider: "anthropic" | "mock";
  apiKey?: string;
  model: string;
}): Decomposer {
  if (cfg.provider === "mock") return new MockDecomposer();
  if (!cfg.apiKey) {
    throw new Error(
      "LLMDecomposer requires an API key (set ANTHROPIC_API_KEY or use the mock decomposer).",
    );
  }
  return new LLMDecomposer({ apiKey: cfg.apiKey, model: cfg.model });
}

/** Everything planRetrieve needs, injected so this module never imports server
 *  state. `retrievePool` closes over the caller's hybrid/lexical choice and pool
 *  size; the K's, rerank flag, reranker and decomposer all come from the caller. */
export interface PlanDeps {
  /** Retrieve a candidate pool for one (sub)query. Closes over the caller's
   *  hybrid/lexical choice + pool size. */
  retrievePool: (q: string) => Promise<RetrievedSection[]>;
  reranker: Reranker;
  decomposer: Decomposer;
  /** Whether to rerank each pool (vs. slice straight through). */
  rerank: boolean;
  /** Single-path floor / cap (mirror cfg.retrieveTopK / cfg.rerankMaxK). */
  singleTopK: number;
  singleMaxK: number;
  /** Multi-path: how many to keep per subquery, and the union cap. */
  multiPerQuery: number;
  multiMaxTotal: number;
}

/** Orchestrate retrieval for a (possibly multi-part) question.
 *
 *  Single path (default — identical to today): retrieve one pool for the whole
 *  question, then rerank to singleTopK (floor) / singleMaxK (cap), or slice.
 *
 *  Multi path: decompose into subqueries; if only one comes back, fall back to
 *  the single path. Otherwise, IN PARALLEL, retrieve+rerank (to multiPerQuery)
 *  for each subquery, then merge: round-robin interleave across the per-query
 *  result lists (so every question gets representation even after the cap),
 *  dedupe by section.id keeping the highest score, and cap at multiMaxTotal. */
export async function planRetrieve(
  question: string,
  _files: unknown,
  deps: PlanDeps,
): Promise<RetrievedSection[]> {
  // --- Single path ---------------------------------------------------------
  if (!isMultiPart(question)) {
    return singlePath(question, deps);
  }

  // --- Multi path ----------------------------------------------------------
  const queries = await deps.decomposer.decompose(question);
  // A single-query decomposition (or a fail-open) is just the single path.
  if (queries.length <= 1) {
    return singlePath(question, deps);
  }

  // Retrieve + rerank each subquery in parallel; one list per subquery.
  const perQuery = await Promise.all(
    queries.map(async (subq) => {
      const pool = await deps.retrievePool(subq);
      return deps.rerank
        ? await deps.reranker.rerank(subq, pool, { topK: deps.multiPerQuery })
        : pool.slice(0, deps.multiPerQuery);
    }),
  );

  return mergeRoundRobin(perQuery, deps.multiMaxTotal);
}

/** The single-question retrieval path (shared by the non-multi case and the
 *  one-subquery fallback). */
async function singlePath(question: string, deps: PlanDeps): Promise<RetrievedSection[]> {
  const pool = await deps.retrievePool(question);
  return deps.rerank
    ? await deps.reranker.rerank(question, pool, { topK: deps.singleTopK, maxK: deps.singleMaxK })
    : pool.slice(0, deps.singleTopK);
}

/** Merge per-query result lists into one capped union.
 *
 *  Order: ROUND-ROBIN across the lists (take each list's #1, then each #2, …),
 *  so that under the cap every subquery is represented before any subquery's
 *  long tail — this is the whole point: a section that only one subquery
 *  surfaces still reaches the answer.
 *
 *  Dedupe: by section.id, keeping the entry with the HIGHEST score (so a section
 *  surfaced strongly by one subquery isn't displaced by a weaker hit from
 *  another). The first (round-robin) position a section appears at fixes its
 *  place in the output order. Capped at maxTotal. */
export function mergeRoundRobin(
  perQuery: RetrievedSection[][],
  maxTotal: number,
): RetrievedSection[] {
  // First pass (any order): find the best score per section id.
  const bestScore = new Map<string, number>();
  for (const list of perQuery) {
    for (const r of list) {
      const prev = bestScore.get(r.section.id);
      if (prev === undefined || r.score > prev) bestScore.set(r.section.id, r.score);
    }
  }

  // Second pass: round-robin to fix output order; emit each id once, at its
  // best score, the first time we reach it.
  const out: RetrievedSection[] = [];
  const emitted = new Set<string>();
  const maxLen = perQuery.reduce((n, l) => Math.max(n, l.length), 0);
  for (let col = 0; col < maxLen && out.length < maxTotal; col++) {
    for (const list of perQuery) {
      if (out.length >= maxTotal) break;
      const r = list[col];
      if (!r) continue;
      const id = r.section.id;
      if (emitted.has(id)) continue;
      emitted.add(id);
      const best = bestScore.get(id) ?? r.score;
      out.push(best === r.score ? r : { ...r, score: best });
    }
  }
  return out;
}
