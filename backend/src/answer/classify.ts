/* ============================================================
   INFERENCE CLASSIFICATION — a post-answer recalibration pass.

   The answer engine (anthropic.ts) blanket-flags EVERY uncited
   text block as `ungrounded: "inference"`. But most uncited
   sentences are connective tissue, transitions, or obvious
   restatements of cited material — not genuine reasoning jumps.
   That over-flagging tanks the confidence rating.

   This pass re-examines each currently-`ungrounded` sentence in
   the context of the full answer (a cheap Haiku call) and
   reclassifies it as:
     - obvious   → CLEAR the flag (transition/restatement/obvious
                   consequence of cited material; no flag needed),
     - inference → keep `ungrounded: "inference"` + explanation,
     - gk        → set `ungrounded: "gk"` + explanation.
   Then confidence + reason are RECOMPUTED from the post-
   classification flags, which is far more forgiving than the
   engine's original harsher classify — matching the /hps310
   skill's "only flag genuine reasoning/outside facts" behaviour.

   Mirrors retrieve/rerank.ts + answer/review.ts: a forced tool
   call, `thinking:{type:"disabled"}`, estimateCost, and FAIL
   OPEN — any API/parse error returns the answer UNCHANGED and
   warns to stderr; it NEVER throws.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import { estimateCost } from "../config.js";
import type {
  AnswerResult,
  AnswerSentence,
  Confidence,
  UngroundedKind,
} from "../types.js";

/** A post-answer classification + recalibration pass. */
export interface Classifier {
  readonly name: string;
  /** Returns a NEW AnswerResult with recalibrated flags + confidence.
   *  Does NOT mutate the input. */
  classify(question: string, answer: AnswerResult): Promise<AnswerResult>;
}

/** A currently-`ungrounded` sentence paired with its real index in
 *  answer.sentences. Only these are candidates for reclassification —
 *  grounded sentences (with citations) are left untouched. */
interface Candidate {
  index: number;
  sentence: AnswerSentence;
}

/** Select the reclassification candidates: sentences that currently have an
 *  `ungrounded` flag AND non-trivial (non-empty) text. `index` is the real
 *  position in answer.sentences so results map back cleanly. Exported for tests. */
export function candidates(answer: AnswerResult): Candidate[] {
  const out: Candidate[] = [];
  answer.sentences.forEach((sentence, index) => {
    if (sentence.ungrounded !== undefined && sentence.text.trim().length > 0) {
      out.push({ index, sentence });
    }
  });
  return out;
}

// ---------------------------------------------------------------
// Confidence recompute — the calibrated, forgiving heuristic.
// ---------------------------------------------------------------

/** The three reclassification verdicts the model may return per candidate. */
type ClassKind = "obvious" | "inference" | "gk";

const VALID_KINDS: ReadonlySet<string> = new Set(["obvious", "inference", "gk"]);

/** Recompute confidence + reason from the POST-classification flags. This
 *  replaces the engine's harsher classify for the final result.
 *
 *  - grounded = sentences with ≥1 citation,
 *  - flagged  = sentences still carrying an `ungrounded` flag
 *               (substantive uncited claims — inference/gk).
 *
 *  Forgiving, matching the skill: a well-grounded answer with a couple of
 *  genuine inferences reads high/medium, not low.
 *    high   — flagged is 0, OR flagged ≤ 1, OR flagged share ≤ ~0.15,
 *    medium — flagged share ≤ ~0.4,
 *    low    — substantive uncited claims dominate, or nothing is grounded.
 *
 *  Exported so the wire-in + tests share one source of truth. */
export function recomputeConfidence(sentences: AnswerSentence[]): {
  confidence: Confidence;
  reason: string;
} {
  const grounded = sentences.filter((s) => s.citations.length > 0).length;
  const flagged = sentences.filter((s) => s.ungrounded !== undefined).length;

  if (grounded === 0 && flagged === 0) {
    return { confidence: "low", reason: "The model produced no grounded answer." };
  }
  if (grounded === 0) {
    // Nothing is grounded but there are substantive uncited claims.
    return {
      confidence: "low",
      reason: `No sentences are grounded in cited notes; ${flagged} substantive claim(s) flagged.`,
    };
  }

  if (flagged === 0) {
    return {
      confidence: "high",
      reason: "Well grounded; no inferences flagged.",
    };
  }

  const considered = grounded + flagged;
  const share = flagged / considered;

  if (flagged <= 1 || share <= 0.15) {
    return {
      confidence: "high",
      reason: `Well grounded; ${flagged} minor inference(s) flagged.`,
    };
  }
  if (share <= 0.4) {
    return {
      confidence: "medium",
      reason: `Mostly grounded; ${flagged} of ${considered} substantive sentence(s) are inferences.`,
    };
  }
  return {
    confidence: "low",
    reason: `Only ${grounded} of ${considered} substantive sentence(s) are grounded in cited notes.`,
  };
}

/** Apply a per-index verdict map onto a COPY of the answer's sentences.
 *  - obvious        → clear `ungrounded` (set to undefined) + drop explanation,
 *  - inference / gk → set `ungrounded` + set explanation.
 *  Only candidate indices are touched; everything else is copied verbatim.
 *  Then recompute confidence/reason. Returns a NEW AnswerResult (no mutation).
 *  Exported so the LLM + mock paths + tests share one applier. */
export function applyClassification(
  answer: AnswerResult,
  verdicts: Map<number, { kind: ClassKind; explanation: string }>,
): AnswerResult {
  const sentences: AnswerSentence[] = answer.sentences.map((s, index) => {
    const v = verdicts.get(index);
    if (v === undefined) return { ...s };
    if (v.kind === "obvious") {
      // Clear the flag: trivial/transitional/restatement — no flag needed.
      const { ungrounded: _u, explanation: _e, ...rest } = s;
      return { ...rest };
    }
    // inference | gk → carry the flag + a one-clause explanation.
    const kind: UngroundedKind = v.kind === "gk" ? "gk" : "inference";
    return {
      ...s,
      ungrounded: kind,
      ...(v.explanation.trim().length > 0 ? { explanation: v.explanation.trim() } : {}),
    };
  });

  const { confidence, reason } = recomputeConfidence(sentences);
  return { ...answer, sentences, confidence, reason };
}

// ---------------------------------------------------------------
// LLM classifier (Haiku) — forced tool call, fail-open.
// ---------------------------------------------------------------

const SYSTEM_PROMPT =
  "You are auditing a tutor's answer to separate genuine inferences and outside " +
  "knowledge from trivial connective text. Each sentence is tagged [G] (grounded " +
  "in cited notes — treat as established context) or [?index] (uncited — you must " +
  "classify it).\n\n" +
  "The test for each [?] sentence: could a reader fully justify it using ONLY the " +
  "cited [G] material?\n" +
  "- 'obvious' — a pure transition or signpost ('The problem this creates', 'How it " +
  "is solved'), or a restatement/summary/direct logical consequence of nearby [G] " +
  "content. It introduces NO new facts, methods, named concepts, or examples.\n" +
  "- 'inference' — a genuine reasoning step, synthesis, or conclusion that goes " +
  "beyond what the notes state (it follows by reasoning, but the reader could not " +
  "get it from the notes alone).\n" +
  "- 'gk' — a fact, method, named concept, example, or detail drawn from general/" +
  "outside knowledge that is NOT in the notes (e.g. applying a statistical " +
  "technique, naming a study, theory, or term, or stating background the notes " +
  "do not contain).\n\n" +
  "Flag substantive uncited content. If a [?] sentence asserts facts, methods, " +
  "named concepts, examples, or conclusions not present in the [G] material, it is " +
  "'inference' or 'gk' — do NOT mark it 'obvious' just because it reads " +
  "authoritatively or fluently. Reserve 'obvious' strictly for transitions and " +
  "restatements of the cited content. When a passage signals it is going beyond the " +
  "notes (e.g. 'this goes beyond the documents', 'your notes don't cover…'), the " +
  "substantive sentences in it are 'inference' or 'gk', not 'obvious'.\n\n" +
  "For 'inference'/'gk' give a one-clause explanation of what is added and why it's " +
  "beyond the notes; for 'obvious' leave the explanation empty.";

/** Tool the model is forced to call, giving us reliable structured output. */
const CLASSIFY_TOOL: Anthropic.Tool = {
  name: "submit_classification",
  description: "Submit a classification for each uncited [?] sentence.",
  input_schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: {
              type: "integer",
              description: "The [?index] of the candidate sentence, exactly as given.",
            },
            kind: {
              type: "string",
              enum: ["obvious", "inference", "gk"],
              description:
                "obvious = transition/restatement/obvious consequence (no flag); inference = a reasoning step beyond the notes; gk = an outside fact not in the notes.",
            },
            explanation: {
              type: "string",
              description:
                "One clause on what is inferred/added and why it's beyond the notes (empty for 'obvious').",
            },
          },
          required: ["index", "kind", "explanation"],
        },
      },
    },
    required: ["items"],
  },
};

/** One parsed classification entry from the model's tool call. */
interface RawItem {
  index: number;
  kind: ClassKind;
  explanation: string;
}

/** Build a compact numbered view of the WHOLE answer: every sentence with a
 *  one-char tag — grounded `[G]` (context only) vs candidate `[?index]` — and
 *  its text, so the model can judge each candidate relative to the grounded
 *  content around it. The candidate's tag carries its real index. */
function buildAnswerView(answer: AnswerResult, candidateIdx: ReadonlySet<number>): string {
  return answer.sentences
    .map((s, index) => {
      const text = s.text.trim();
      if (candidateIdx.has(index)) return `[?${index}] ${text}`;
      // Everything else is grounded/context: cited prose or empty connective.
      return `[G] ${text}`;
    })
    .filter((line) => line.length > 4) // drop pure-empty connective fragments
    .join("\n");
}

/** LLM classifier. Forces a `submit_classification` tool call on Claude (Haiku
 *  by default) with thinking disabled for speed/cost, parses the structured
 *  output, applies it, and recomputes confidence. FAILS OPEN on any error. */
export class LLMClassifier implements Classifier {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model?: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-haiku-4-5";
  }

  async classify(question: string, answer: AnswerResult): Promise<AnswerResult> {
    const cands = candidates(answer);
    // No candidates → nothing to recalibrate; return unchanged, no API call.
    if (cands.length === 0) return answer;

    const candidateIdx = new Set(cands.map((c) => c.index));

    try {
      const response = await this.call(question, answer, candidateIdx);
      const parsed = this.parse(response);
      if (parsed === null) return this.failOpen(answer, "no tool call returned");

      // Honour only indices we actually sent as candidates, once each.
      const verdicts = new Map<number, { kind: ClassKind; explanation: string }>();
      for (const item of parsed) {
        if (!candidateIdx.has(item.index) || verdicts.has(item.index)) continue;
        verdicts.set(item.index, { kind: item.kind, explanation: item.explanation });
      }
      // Unmentioned candidates KEEP their existing flag (the engine's
      // "inference") rather than being cleared — biasing against under-flagging
      // when the model omits a verdict. applyClassification leaves any index
      // without a verdict untouched.

      // Don't clobber answer.usage — the answer keeps its own (Opus) usage.
      return applyClassification(answer, verdicts);
    } catch (err) {
      return this.failOpen(answer, err instanceof Error ? err.message : String(err));
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(
    question: string,
    answer: AnswerResult,
    candidateIdx: ReadonlySet<number>,
  ): Promise<Anthropic.Message> {
    const view = buildAnswerView(answer, candidateIdx);
    return this.client.messages.create({
      model: this.model,
      // Each item (index + kind + short explanation) runs ~50-80 output tokens;
      // a dozen candidates plus headroom fit comfortably in 1200, sized not to
      // truncate the tool JSON (which would force a fail-open).
      max_tokens: 3000,
      // Disable thinking to stay fast + cheap; no temperature.
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [CLASSIFY_TOOL],
      tool_choice: { type: "tool", name: "submit_classification" },
      messages: [
        {
          role: "user",
          content: `Question: ${question}\n\nAnswer (classify each [?] line):\n${view}`,
        },
      ],
    });
  }

  /** Pull the `items` array out of the forced tool_use block.
   *  Returns null if there is no usable tool call. */
  private parse(response: Anthropic.Message): RawItem[] | null {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_classification") continue;
      const input = block.input as { items?: unknown };
      if (!Array.isArray(input.items)) return null;
      const out: RawItem[] = [];
      for (const raw of input.items) {
        if (raw && typeof raw === "object") {
          const o = raw as Record<string, unknown>;
          if (
            typeof o.index === "number" &&
            typeof o.kind === "string" &&
            VALID_KINDS.has(o.kind)
          ) {
            out.push({
              index: Math.round(o.index),
              kind: o.kind as ClassKind,
              explanation: typeof o.explanation === "string" ? o.explanation : "",
            });
          }
        }
      }
      return out;
    }
    return null;
  }

  /** Fail open: warn and return the answer UNCHANGED. Never throws. */
  private failOpen(answer: AnswerResult, why: string): AnswerResult {
    console.warn(`LLMClassifier: failing open (${why}); answer left uncalibrated.`);
    return answer;
  }

  /** Estimate the USD cost of a classify call from a usage block. Exposed so
   *  callers (e.g. a smoke script) can report it. */
  cost(usage: Anthropic.Usage): number {
    return estimateCost(this.model, usage.input_tokens, usage.output_tokens);
  }
}

// ---------------------------------------------------------------
// Mock classifier — deterministic, network-free (offline + tests).
// ---------------------------------------------------------------

/** Transitional leads: a candidate that starts with one of these (or is short)
 *  is treated as 'obvious' (cleared). Lowercase, matched at the start. */
const OBVIOUS_LEADS: readonly string[] = [
  "in other words",
  "this",
  "that",
  "these",
  "those",
  "so ",
  "so,",
  "thus",
  "therefore",
  "indeed",
  "the problem",
  "how ",
  "in short",
  "put differently",
  "as such",
  "in turn",
];

/** Word count of a candidate's trimmed text. */
function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Deterministic, network-free classifier. A transparent rule: a candidate is
 *  'obvious' (cleared) when its text is short (< 8 words) OR starts with a
 *  transitional lead; otherwise it's kept as 'inference' with a generic
 *  explanation. Recomputes confidence identically to the LLM path. Used offline
 *  and in tests. */
export class MockClassifier implements Classifier {
  readonly name = "mock";

  async classify(_question: string, answer: AnswerResult): Promise<AnswerResult> {
    const cands = candidates(answer);
    if (cands.length === 0) return answer;

    const verdicts = new Map<number, { kind: ClassKind; explanation: string }>();
    for (const { index, sentence } of cands) {
      const text = sentence.text.trim();
      const lower = text.toLowerCase();
      const isObvious =
        wordCount(text) < 8 || OBVIOUS_LEADS.some((lead) => lower.startsWith(lead));
      verdicts.set(
        index,
        isObvious
          ? { kind: "obvious", explanation: "" }
          : { kind: "inference", explanation: "reasoning beyond the notes" },
      );
    }
    return applyClassification(answer, verdicts);
  }
}

/** Build the configured classifier. Returns a MockClassifier for "mock"
 *  (network-free), and an LLMClassifier for "anthropic" (throwing clearly if
 *  no apiKey). Mirrors createReranker / createReviewer. */
export function createClassifier(cfg: {
  provider: "anthropic" | "mock";
  apiKey?: string;
  model: string;
}): Classifier {
  if (cfg.provider === "mock") return new MockClassifier();
  if (!cfg.apiKey) {
    throw new Error(
      "LLMClassifier requires an API key (set ANTHROPIC_API_KEY or use the mock classifier).",
    );
  }
  return new LLMClassifier({ apiKey: cfg.apiKey, model: cfg.model });
}
