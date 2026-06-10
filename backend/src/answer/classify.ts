/* ============================================================
   INFERENCE CLASSIFICATION — a notes-grounded audit pass.

   The answer engine (anthropic.ts) blanket-flags every UNCITED
   text block as `ungrounded: "inference"`. That over-flags, and
   it also UNDER-flags: the engine never sees the source notes, so

     1. FALSE POSITIVES — the Citations API splits a sentence into
        fragments at citation boundaries. An uncited fragment of an
        otherwise-grounded sentence (e.g. "…the problem" before the
        cited "cannot be fixed by water alone") looks like an
        inference even though the claim IS in the notes.
     2. FALSE NEGATIVES — a sentence that CITES a concept but then
        APPLIES it to a novel scenario to reach a conclusion the
        notes don't state ("the mouse is demonstrating episodic-like
        memory") is never examined, because cited sentences aren't
        candidates.

   This pass gives the classifier the actual SOURCE NOTES and lets
   it judge EVERY claim-bearing sentence — cited OR uncited — and
   return ONLY the genuine inferences / outside-knowledge. Output
   stays small and the default is "not flagged". A flagged sentence
   KEEPS any citations it has (a sentence can be cited AND make an
   inferential leap).

   Mirrors retrieve/rerank.ts + answer/review.ts: a forced tool
   call, `thinking:{type:"disabled"}`, estimateCost, and FAIL OPEN —
   any API/parse error returns the answer UNCHANGED and warns to
   stderr; it NEVER throws.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import { estimateCost } from "../config.js";
import type {
  AnswerResult,
  AnswerSentence,
  Confidence,
  UngroundedKind,
} from "../types.js";

/** The notes the answer drew from — what the classifier audits against.
 *  The server/CLI map their retrieved sections to this shape. */
export interface SourceNote {
  label: string;
  title: string;
  md: string;
}

/** A notes-grounded classification + recalibration pass. */
export interface Classifier {
  readonly name: string;
  /** Returns a NEW AnswerResult with recalibrated flags + confidence,
   *  judging every claim-bearing sentence against `sources`. Does NOT
   *  mutate the input. */
  classify(
    question: string,
    answer: AnswerResult,
    sources: SourceNote[],
  ): Promise<AnswerResult>;
}

/** A claim-bearing sentence paired with its real index in answer.sentences. */
interface Candidate {
  index: number;
  sentence: AnswerSentence;
}

/** Select the claim-bearing sentences the classifier should judge: non-empty,
 *  more than ~3 words, and NOT a pure markdown heading line (skip text starting
 *  with `#`). CITED and UNCITED sentences are both candidates. `index` is the
 *  real position in answer.sentences so results map back cleanly. Exported for
 *  tests. */
export function candidates(answer: AnswerResult): Candidate[] {
  const out: Candidate[] = [];
  answer.sentences.forEach((sentence, index) => {
    const text = sentence.text.trim();
    if (text.length === 0) return;
    if (text.startsWith("#")) return; // pure markdown heading line
    if (wordCount(text) <= 3) return; // too short to bear a claim
    out.push({ index, sentence });
  });
  return out;
}

// ---------------------------------------------------------------
// Confidence recompute — the calibrated, forgiving heuristic.
// ---------------------------------------------------------------

/** The two flag kinds the model may return per sentence. */
type ClassKind = UngroundedKind; // "inference" | "gk"

const VALID_KINDS: ReadonlySet<string> = new Set(["inference", "gk"]);

/** Recompute confidence + reason from the POST-classification flags.
 *
 *  Note: flagged now includes CITED-but-flagged sentences (a cited sentence
 *  can still make an inferential leap), so grounded is computed as "has a
 *  citation AND is not flagged".
 *
 *  - grounded = sentences with ≥1 citation AND not `ungrounded`,
 *  - flagged  = sentences with an `ungrounded` flag (inference/gk).
 *
 *  Forgiving, matching the /hps310 skill: a well-grounded answer with a couple
 *  of genuine inferences reads high/medium, not low.
 *    high   — flagged is 0, OR flagged ≤ 1, OR flagged share ≤ ~0.15,
 *    medium — flagged share ≤ ~0.4,
 *    low    — substantive inferences dominate, or nothing is grounded.
 *
 *  Exported so the wire-in + tests share one source of truth. */
export function recomputeConfidence(sentences: AnswerSentence[]): {
  confidence: Confidence;
  reason: string;
} {
  const grounded = sentences.filter(
    (s) => s.citations.length > 0 && s.ungrounded === undefined,
  ).length;
  const flagged = sentences.filter((s) => s.ungrounded !== undefined).length;

  if (grounded === 0 && flagged === 0) {
    return { confidence: "low", reason: "The model produced no grounded answer." };
  }
  if (grounded === 0) {
    // Nothing is grounded but there are substantive flagged claims.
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

/** Apply per-index flags onto a COPY of the answer's sentences.
 *  - The answer engine blanket-flags EVERY uncited block as "inference"; that
 *    flag is meaningless after this pass, so it is CLEARED on every sentence
 *    (including headings and tiny connective fragments the classifier never
 *    judged — otherwise they'd keep the stale engine flag).
 *  - Then each returned flag sets `ungrounded`=kind + `explanation` on its index.
 *  - CITATIONS ARE PRESERVED on every sentence, including flagged ones.
 *  Then recompute confidence/reason. Returns a NEW AnswerResult (no mutation).
 *  Exported so the LLM + mock paths + tests share one applier. */
export function applyClassification(
  answer: AnswerResult,
  flags: Map<number, { kind: ClassKind; explanation: string }>,
): AnswerResult {
  const sentences: AnswerSentence[] = answer.sentences.map((s, index) => {
    // Clear the engine's blanket flag on every sentence (citations preserved).
    const { ungrounded: _u, explanation: _e, ...rest } = s;
    const flag = flags.get(index);
    if (flag === undefined) return { ...rest }; // not flagged ⇒ grounded/obvious

    const kind: UngroundedKind = flag.kind === "gk" ? "gk" : "inference";
    return {
      ...rest,
      ungrounded: kind,
      ...(flag.explanation.trim().length > 0
        ? { explanation: flag.explanation.trim() }
        : {}),
    };
  });

  const { confidence, reason } = recomputeConfidence(sentences);
  return { ...answer, sentences, confidence, reason };
}

// ---------------------------------------------------------------
// LLM classifier (Haiku) — forced tool call, fail-open.
// ---------------------------------------------------------------

const SYSTEM_PROMPT =
  "You audit a tutor's answer against the student's SOURCE NOTES, deciding which " +
  "sentences genuinely go BEYOND the notes. Default to GROUNDED — flag sparingly.\n\n" +
  "A sentence is GROUNDED (do NOT flag) if its claim is supported by the SOURCE " +
  "NOTES, whether or not it was formally cited. BEFORE flagging anything, check " +
  "the notes: if the fact, term, mechanism, definition, or concept appears in or " +
  "follows from the notes, it is grounded. The answer is split into fragments at " +
  "citation points, so a fragment may just continue a grounded sentence — judge by " +
  "full meaning with the notes and surrounding sentences.\n\n" +
  "Two flag kinds, used sparingly:\n" +
  "- 'inference' — a genuine reasoning leap, synthesis, or APPLYING a concept to a " +
  "new SPECIFIC scenario to reach a conclusion the notes do not state (e.g. " +
  "concluding that THIS particular animal demonstrates a named memory type, or " +
  "mapping THIS patient's symptom to a region). Flag this even if the sentence " +
  "cites the underlying concept — the citation grounds the concept, but the " +
  "application to the new case is the inference.\n" +
  "- 'gk' — a specific fact, method, named study, or term that is genuinely ABSENT " +
  "from the source notes.\n\n" +
  "HARD RULES:\n" +
  "- A CITED sentence can NEVER be 'gk' (the citation proves the content is in the " +
  "notes). A cited sentence may only be flagged 'inference', and only for a real " +
  "application/conclusion leap.\n" +
  "- Do NOT flag a term or concept as 'gk' if it appears anywhere in the SOURCE " +
  "NOTES — finding it there makes it grounded.\n" +
  "- Definitions and mechanism descriptions drawn from the notes are grounded. When " +
  "unsure, do NOT flag.\n" +
  "- Each note may be shown only in part (long notes are truncated). Do NOT assert a " +
  "term is absent from the notes on a partial view: if a named concept plausibly " +
  "belongs to a topic the notes clearly cover (e.g. a named clinical sign within a " +
  "brain region the notes describe), treat it as grounded, not 'gk'. Reserve 'gk' for " +
  "facts that clearly belong to a DIFFERENT topic than anything in the notes.\n\n" +
  "Return ONLY the inference/gk sentences (omit every grounded one); for each give a " +
  "one-clause explanation of what goes beyond the notes.";

/** Tool the model is forced to call, giving us reliable structured output.
 *  The model returns ONLY the sentences that are genuine inferences / outside
 *  knowledge — everything omitted is treated as grounded/obvious. */
const CLASSIFY_TOOL: Anthropic.Tool = {
  name: "submit_flags",
  description:
    "Submit ONLY the answer sentences that go beyond the source notes (genuine " +
    "inferences or outside knowledge). Omit every grounded/obvious sentence.",
  input_schema: {
    type: "object",
    properties: {
      flags: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: {
              type: "integer",
              description: "The [index] of the answer sentence, exactly as given.",
            },
            kind: {
              type: "string",
              enum: ["inference", "gk"],
              description:
                "inference = a reasoning leap / synthesis / application to a new scenario beyond the notes; gk = an outside fact, method, named study, or term not in the notes.",
            },
            explanation: {
              type: "string",
              description: "One clause on what goes beyond the notes.",
            },
          },
          required: ["index", "kind", "explanation"],
        },
      },
    },
    required: ["flags"],
  },
};

/** One parsed flag from the model's tool call. */
interface RawFlag {
  index: number;
  kind: ClassKind;
  explanation: string;
}

/** Collapse newlines/runs of whitespace to single spaces. */
function singleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Build the two-part view the model audits:
 *  (a) SOURCE NOTES — each as `[label] title: <md truncated to ~600 chars>`,
 *  (b) ANSWER — every claim-bearing sentence as `[index] (cited|uncited) <text>`. */
function buildView(
  sources: SourceNote[],
  candidates: Candidate[],
): string {
  const notes =
    sources.length === 0
      ? "(no source notes provided)"
      : sources
          .map((n) => {
            const md = singleLine(n.md).slice(0, 4000);
            return `[${n.label}] ${singleLine(n.title)}: ${md}`;
          })
          .join("\n");

  const answer = candidates
    .map((c) => {
      const tag = c.sentence.citations.length > 0 ? "cited" : "uncited";
      return `[${c.index}] (${tag}) ${singleLine(c.sentence.text)}`;
    })
    .join("\n");

  return `SOURCE NOTES:\n${notes}\n\nANSWER (judge each line):\n${answer}`;
}

/** LLM classifier. Forces a `submit_flags` tool call on Claude (Haiku by
 *  default) with thinking disabled for speed/cost, parses the structured
 *  output, applies it, and recomputes confidence. FAILS OPEN on any error. */
export class LLMClassifier implements Classifier {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model?: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-haiku-4-5";
  }

  async classify(
    question: string,
    answer: AnswerResult,
    sources: SourceNote[],
  ): Promise<AnswerResult> {
    const cands = candidates(answer);
    // No claim-bearing sentences → nothing to audit; return unchanged, no call.
    if (cands.length === 0) return answer;

    const candidateIdx = new Set(cands.map((c) => c.index));

    try {
      const response = await this.call(question, sources, cands);
      const parsed = this.parse(response);
      if (parsed === null) return this.failOpen(answer, "no tool call returned");

      // Honour only indices we actually sent as candidates, once each.
      const flags = new Map<number, { kind: ClassKind; explanation: string }>();
      for (const f of parsed) {
        if (!candidateIdx.has(f.index) || flags.has(f.index)) continue;
        // Hard rule: a CITED sentence can't be general knowledge (the citation
        // proves it's in the notes). Drop stray gk flags on cited sentences.
        const cited = (answer.sentences[f.index]?.citations.length ?? 0) > 0;
        if (f.kind === "gk" && cited) continue;
        flags.set(f.index, { kind: f.kind, explanation: f.explanation });
      }
      // Don't clobber answer.usage — the answer keeps its own (Opus) usage.
      return applyClassification(answer, flags);
    } catch (err) {
      return this.failOpen(answer, err instanceof Error ? err.message : String(err));
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(
    question: string,
    sources: SourceNote[],
    cands: Candidate[],
  ): Promise<Anthropic.Message> {
    const view = buildView(sources, cands);
    return this.client.messages.create({
      model: this.model,
      // Output is just the flags (index + kind + short explanation); 1500 is
      // ample headroom and won't truncate the tool JSON (which would fail open).
      max_tokens: 1500,
      // Disable thinking to stay fast + cheap; no temperature.
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [CLASSIFY_TOOL],
      tool_choice: { type: "tool", name: "submit_flags" },
      messages: [
        {
          role: "user",
          content: `Question: ${question}\n\n${view}`,
        },
      ],
    });
  }

  /** Pull the `flags` array out of the forced tool_use block.
   *  Returns null if there is no usable tool call. */
  private parse(response: Anthropic.Message): RawFlag[] | null {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_flags") continue;
      const input = block.input as { flags?: unknown };
      if (!Array.isArray(input.flags)) return null;
      const out: RawFlag[] = [];
      for (const raw of input.flags) {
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

/** Application/conclusion leads: a candidate whose lowercased text CONTAINS one
 *  of these is treated as an `inference` (it applies a concept or draws a
 *  conclusion). Matched anywhere in the sentence. */
const INFERENCE_LEADS: readonly string[] = [
  "this is demonstrating",
  "is demonstrating",
  "this shows",
  "therefore",
  "this means",
  "it follows",
  "is exactly",
  "fits the",
  "is an example of",
];

/** Word count of a candidate's trimmed text. */
function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Deterministic, network-free classifier. A transparent rule: a candidate is
 *  flagged `inference` when its lowercased text contains an application/
 *  conclusion lead AND it is not a short transition (> 4 words); otherwise it is
 *  left grounded. Clears all candidates first, then sets flags per the rule, and
 *  recomputes confidence identically to the LLM path. Used offline and in
 *  tests. */
export class MockClassifier implements Classifier {
  readonly name = "mock";

  async classify(
    _question: string,
    answer: AnswerResult,
    _sources: SourceNote[],
  ): Promise<AnswerResult> {
    const cands = candidates(answer);
    if (cands.length === 0) return answer;

    const candidateIdx = new Set(cands.map((c) => c.index));
    const flags = new Map<number, { kind: ClassKind; explanation: string }>();
    for (const { index, sentence } of cands) {
      const text = sentence.text.trim();
      const lower = text.toLowerCase();
      const isInference =
        wordCount(text) > 4 && INFERENCE_LEADS.some((lead) => lower.includes(lead));
      if (isInference) {
        flags.set(index, {
          kind: "inference",
          explanation: "applies a concept to reach a conclusion beyond the notes",
        });
      }
    }
    return applyClassification(answer, flags);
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
