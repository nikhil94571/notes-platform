/* ============================================================
   STRICT REVIEW — a verification pass over a generated answer.
   Mirrors the /hps310 skill's "verify" stage, cost-efficiently:
   after the answer is produced (Opus + Citations), a separate,
   cheaper Sonnet reviewer fact-checks each claim-bearing sentence
   against the exact source text it cites (does the quote actually
   support the claim? is it factually sound?) and returns per-
   sentence verdicts. Gated behind a per-request `review` flag.

   Safety: the LLM reviewer FAILS OPEN. Any API/parsing failure
   returns a safe ReviewResult (no verdicts, "Review unavailable.")
   and warns to stderr — review is an augment, never a dependency.
   It NEVER throws. Mirrors the shape of retrieve/rerank.ts.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import { estimateCost } from "../config.js";
import type {
  AnswerResult,
  AnswerSentence,
  ReviewResult,
  ReviewVerdict,
  SentenceReview,
} from "../types.js";

/** A verification pass over a generated answer. */
export interface Reviewer {
  readonly name: string;
  review(question: string, answer: AnswerResult): Promise<ReviewResult>;
}

/** A claim-bearing sentence paired with its real index in answer.sentences.
 *  Pure connective fragments (no citations, no ungrounded flag, no text) are
 *  skipped; everything else is reviewed, with `index` pointing at the true
 *  position so verdicts map back onto the original answer. */
interface Claim {
  index: number;
  sentence: AnswerSentence;
}

/** Select the claim-bearing sentences: those with ≥1 citation OR an
 *  `ungrounded` flag. Skip empty/connective fragments. `index` is the real
 *  position in answer.sentences. Exported for tests. */
export function claimBearing(answer: AnswerResult): Claim[] {
  const out: Claim[] = [];
  answer.sentences.forEach((sentence, index) => {
    const hasCitation = sentence.citations.length > 0;
    const isUngrounded = sentence.ungrounded !== undefined;
    const hasText = sentence.text.trim().length > 0;
    if ((hasCitation || isUngrounded) && hasText) {
      out.push({ index, sentence });
    }
  });
  return out;
}

const SYSTEM_PROMPT =
  "You are a strict fact-checker reviewing a tutor's answer. For each numbered " +
  "claim you are given the claim and the exact source text it cites. Verdicts: " +
  "'supported' = the cited source fully supports the claim; 'partial' = only " +
  "partly supported or slightly overreaches the source; 'unsupported' = the " +
  "cited text does not support it or the claim is factually wrong. Be strict: " +
  "flag overreach, unstated leaps, and hallucination. For claims marked " +
  "no-source, judge factual soundness from well-established knowledge and prefer " +
  "'partial'/'unsupported' if dubious. Keep notes to one clause.";

/** One parsed review entry from the model's tool call. */
interface RawReview {
  index: number;
  verdict: ReviewVerdict;
  note: string;
}

const VALID_VERDICTS: ReadonlySet<string> = new Set([
  "supported",
  "partial",
  "unsupported",
]);

/** Tool the model is forced to call, giving us reliable structured output. */
const REVIEW_TOOL: Anthropic.Tool = {
  name: "submit_review",
  description: "Submit a verdict for each numbered claim, plus an overall summary.",
  input_schema: {
    type: "object",
    properties: {
      reviews: {
        type: "array",
        items: {
          type: "object",
          properties: {
            index: {
              type: "integer",
              description: "The claim's number, exactly as given.",
            },
            verdict: {
              type: "string",
              enum: ["supported", "partial", "unsupported"],
              description:
                "supported = source fully supports; partial = overreach/partial; unsupported = unsupported or wrong.",
            },
            note: {
              type: "string",
              description: "One clause explaining a partial/unsupported verdict (empty when clean).",
            },
          },
          required: ["index", "verdict", "note"],
        },
      },
      summary: {
        type: "string",
        description: "One-line overall assessment of the answer's faithfulness.",
      },
    },
    required: ["reviews", "summary"],
  },
};

/** Build the compact numbered claim list shown to the reviewer. Each line
 *  carries the claim's real index, the claim text, and — if grounded — the
 *  cited source quotes (with each citation's label); if ungrounded, a
 *  no-source marker. */
function buildClaimList(claims: Claim[]): string {
  return claims
    .map(({ index, sentence }) => {
      const head = `[${index}] CLAIM: ${sentence.text.trim()}`;
      if (sentence.citations.length > 0) {
        const sources = sentence.citations
          .map((c) => `(${c.label}) "${c.citedText}"`)
          .join("  ");
        return `${head}\n      SOURCE: ${sources}`;
      }
      return `${head}\n      SOURCE: (no source — inference/general knowledge)`;
    })
    .join("\n\n");
}

/** LLM reviewer. Forces a `submit_review` tool call on Claude (Sonnet by
 *  default) with thinking disabled for speed/cost, parses the structured
 *  output into per-sentence verdicts. FAILS OPEN on any error. */
export class LLMReviewer implements Reviewer {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model?: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-sonnet-4-6";
  }

  async review(question: string, answer: AnswerResult): Promise<ReviewResult> {
    const claims = claimBearing(answer);
    // Nothing to check → a clean, network-free trivial result.
    if (claims.length === 0) {
      return {
        model: this.model,
        sentences: [],
        supported: 0,
        total: 0,
        summary: "0/0 claims verified",
      };
    }

    const validIndices = new Set(claims.map((c) => c.index));

    try {
      const response = await this.call(question, claims);
      const parsed = this.parse(response);
      if (parsed === null) return this.failOpen(claims.length, "no tool call returned");

      const sentences: SentenceReview[] = [];
      const seen = new Set<number>();
      for (const r of parsed.reviews) {
        // Only honour indices we actually sent, once each.
        if (!validIndices.has(r.index) || seen.has(r.index)) continue;
        seen.add(r.index);
        sentences.push({ index: r.index, verdict: r.verdict, note: r.note });
      }

      const supported = sentences.filter((s) => s.verdict === "supported").length;
      const total = claims.length;
      const summary =
        parsed.summary.trim().length > 0
          ? parsed.summary.trim()
          : `${supported}/${total} claims verified`;

      return {
        model: this.model,
        sentences,
        supported,
        total,
        summary,
        usage: this.usage(response.usage),
      };
    } catch (err) {
      return this.failOpen(claims.length, err instanceof Error ? err.message : String(err));
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(question: string, claims: Claim[]): Promise<Anthropic.Message> {
    const list = buildClaimList(claims);
    return this.client.messages.create({
      model: this.model,
      // Each verdict (index + verdict + short note) runs ~50-90 output tokens;
      // ~12 verdicts plus a summary need ~1K, so 1200 covers the realistic
      // claim count with headroom while staying cheap — sized not to truncate.
      max_tokens: 1200,
      // Disable thinking to stay fast + cheap; no temperature.
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [REVIEW_TOOL],
      tool_choice: { type: "tool", name: "submit_review" },
      messages: [
        {
          role: "user",
          content: `Question: ${question}\n\nClaims to review:\n${list}`,
        },
      ],
    });
  }

  /** Pull the `reviews` array + `summary` out of the forced tool_use block.
   *  Returns null if there is no usable tool call. */
  private parse(
    response: Anthropic.Message,
  ): { reviews: RawReview[]; summary: string } | null {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_review") continue;
      const input = block.input as { reviews?: unknown; summary?: unknown };
      if (!Array.isArray(input.reviews)) return null;
      const reviews: RawReview[] = [];
      for (const raw of input.reviews) {
        if (raw && typeof raw === "object") {
          const o = raw as Record<string, unknown>;
          if (
            typeof o.index === "number" &&
            typeof o.verdict === "string" &&
            VALID_VERDICTS.has(o.verdict)
          ) {
            reviews.push({
              index: Math.round(o.index),
              verdict: o.verdict as ReviewVerdict,
              note: typeof o.note === "string" ? o.note : "",
            });
          }
        }
      }
      return { reviews, summary: typeof input.summary === "string" ? input.summary : "" };
    }
    return null;
  }

  /** Fail open: warn and return a safe, no-verdict result. Never throws. */
  private failOpen(total: number, why: string): ReviewResult {
    console.warn(`LLMReviewer: failing open (${why}); review unavailable.`);
    return {
      model: this.model,
      sentences: [],
      supported: 0,
      total,
      summary: "Review unavailable.",
    };
  }

  private usage(u: Anthropic.Usage): ReviewResult["usage"] {
    const inputTokens = u.input_tokens;
    const outputTokens = u.output_tokens;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    return {
      inputTokens,
      outputTokens,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
      estimatedCostUsd: estimateCost(this.model, inputTokens, outputTokens, cacheRead, cacheWrite),
      model: this.model,
    };
  }
}

/** Deterministic, network-free reviewer: marks every grounded claim
 *  "supported" and every ungrounded claim "partial". Used for tests and
 *  whenever no API key is available (offline mock path). */
export class MockReviewer implements Reviewer {
  readonly name = "mock";
  private readonly model: string;

  constructor(cfg?: { model?: string }) {
    this.model = cfg?.model || "claude-sonnet-4-6";
  }

  async review(_question: string, answer: AnswerResult): Promise<ReviewResult> {
    const claims = claimBearing(answer);
    const sentences: SentenceReview[] = claims.map(({ index, sentence }) =>
      sentence.ungrounded !== undefined
        ? { index, verdict: "partial", note: "unverified inference" }
        : { index, verdict: "supported", note: "" },
    );
    const supported = sentences.filter((s) => s.verdict === "supported").length;
    const total = claims.length;
    return {
      model: this.model,
      sentences,
      supported,
      total,
      summary: `${supported}/${total} claims verified (mock)`,
    };
  }
}

/** Build the configured reviewer. Returns an LLMReviewer for anthropic
 *  (throwing clearly if no apiKey), else a MockReviewer for the offline path. */
export function createReviewer(cfg: {
  provider: "anthropic" | "mock";
  apiKey?: string;
  model: string;
}): Reviewer {
  if (cfg.provider === "mock") return new MockReviewer({ model: cfg.model });
  if (!cfg.apiKey) {
    throw new Error(
      "LLMReviewer requires an API key (set ANTHROPIC_API_KEY or use the mock reviewer).",
    );
  }
  return new LLMReviewer({ apiKey: cfg.apiKey, model: cfg.model });
}
