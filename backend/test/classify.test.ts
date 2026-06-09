/* ============================================================
   TESTS — inference-classification (recalibration) pass. Network-free.
   Covers:
     - MockClassifier: obvious-lead / short candidates get cleared
       (ungrounded undefined), substantive ones keep inference +
       explanation, grounded sentences are left untouched,
     - candidates: only flagged + non-trivial sentences, real indices,
     - recomputeConfidence: all-grounded → high, mostly-grounded + 1
       flag → high/medium, many flags → low,
     - LLMClassifier fail-open: a stubbed call that throws (or returns
       no tool call) returns the answer UNCHANGED and NEVER throws; a
       valid stub parses kinds, clears 'obvious', sets inference/gk,
     - createClassifier: MockClassifier for mock, LLMClassifier for
       anthropic with a key, throws on anthropic with no key.
   ============================================================ */

import { describe, it, expect, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { AnswerResult, AnswerSentence, Citation } from "../src/types.js";
import {
  candidates,
  createClassifier,
  LLMClassifier,
  MockClassifier,
  recomputeConfidence,
} from "../src/answer/classify.js";

// --- Fixtures ---------------------------------------------------------------

function cite(label: string, text: string): Citation {
  return { sectionId: "s1", fileId: "f1", label, citedText: text, startChar: 0, endChar: text.length };
}

const grounded1: AnswerSentence = {
  text: "Functional modularisation means the visual system splits processing across specialised, independent modules.",
  citations: [cite("W6·C2", "vision is functionally modular")],
};
const grounded2: AnswerSentence = {
  text: "Colour, motion, and form are each handled by dedicated pathways.",
  citations: [cite("W6·C2", "separate pathways for colour, motion, form")],
};
// Short / transitional uncited sentences — should be cleared by the mock rule.
const transitional: AnswerSentence = {
  text: "The problem this creates.",
  citations: [],
  ungrounded: "inference",
};
const shortUncited: AnswerSentence = {
  text: "In other words, the brain divides labour.",
  citations: [],
  ungrounded: "inference",
};
// Substantive uncited claim — should stay flagged by the mock rule.
const substantive: AnswerSentence = {
  text: "Binding might be solved through temporal synchrony, where neurons firing in phase signal that they encode features of the same object.",
  citations: [],
  ungrounded: "inference",
};
const empty: AnswerSentence = { text: "", citations: [], ungrounded: "inference" }; // skipped

function answer(sentences: AnswerSentence[], over?: Partial<AnswerResult>): AnswerResult {
  return {
    mode: "full",
    sentences,
    confidence: "low",
    reason: "test",
    sources: 1,
    retrieved: [],
    ...over,
  };
}

// --- candidates -------------------------------------------------------------

describe("candidates", () => {
  it("selects flagged + non-trivial sentences with real indices, skips grounded/empty", () => {
    const a = answer([grounded1, transitional, empty, substantive]);
    const c = candidates(a);
    expect(c.map((x) => x.index)).toEqual([1, 3]); // 0 grounded, 2 empty → skipped
  });
});

// --- recomputeConfidence ----------------------------------------------------

describe("recomputeConfidence", () => {
  it("all-grounded → high", () => {
    const r = recomputeConfidence([grounded1, grounded2]);
    expect(r.confidence).toBe("high");
  });

  it("mostly-grounded + 1 flag → high (forgiving)", () => {
    const flag: AnswerSentence = { text: "x", citations: [], ungrounded: "inference" };
    const r = recomputeConfidence([grounded1, grounded2, flag]);
    expect(r.confidence).toBe("high"); // flagged <= 1
    expect(r.reason).toMatch(/1 minor inference/);
  });

  it("moderate share → medium", () => {
    // 3 grounded, 2 flagged → share 0.4 → medium.
    const flag = (): AnswerSentence => ({ text: "x", citations: [], ungrounded: "inference" });
    const r = recomputeConfidence([grounded1, grounded2, grounded1, flag(), flag()]);
    expect(r.confidence).toBe("medium");
  });

  it("many flags dominating → low", () => {
    const flag = (): AnswerSentence => ({ text: "x", citations: [], ungrounded: "inference" });
    const r = recomputeConfidence([grounded1, flag(), flag(), flag(), flag()]);
    expect(r.confidence).toBe("low");
  });

  it("nothing grounded → low", () => {
    const flag: AnswerSentence = { text: "x", citations: [], ungrounded: "gk" };
    const r = recomputeConfidence([flag]);
    expect(r.confidence).toBe("low");
  });
});

// --- MockClassifier ---------------------------------------------------------

describe("MockClassifier", () => {
  it("clears obvious-lead / short candidates, keeps substantive as inference, leaves grounded untouched", async () => {
    const a = answer([grounded1, transitional, shortUncited, substantive, grounded2]);
    const out = await new MockClassifier().classify("q", a);

    // Grounded sentences untouched (no ungrounded flag, citations intact).
    expect(out.sentences[0]!.ungrounded).toBeUndefined();
    expect(out.sentences[0]!.citations).toHaveLength(1);
    expect(out.sentences[4]!.ungrounded).toBeUndefined();

    // Transitional ("The problem this creates." — starts with "the problem"/short) → cleared.
    expect(out.sentences[1]!.ungrounded).toBeUndefined();
    expect(out.sentences[1]!.explanation).toBeUndefined();
    // "In other words, ..." → cleared by transitional lead.
    expect(out.sentences[2]!.ungrounded).toBeUndefined();

    // Substantive long claim → kept as inference with explanation.
    expect(out.sentences[3]!.ungrounded).toBe("inference");
    expect(out.sentences[3]!.explanation).toBe("reasoning beyond the notes");

    // Confidence recomputed: 2 grounded + 1 flagged → high (flagged <= 1).
    expect(out.confidence).toBe("high");
  });

  it("does not mutate the input answer", async () => {
    const a = answer([transitional]);
    await new MockClassifier().classify("q", a);
    expect(a.sentences[0]!.ungrounded).toBe("inference"); // original untouched
  });

  it("returns the answer unchanged when there are no candidates (no flags)", async () => {
    const a = answer([grounded1, grounded2], { confidence: "high", reason: "orig" });
    const out = await new MockClassifier().classify("q", a);
    expect(out).toBe(a); // same reference — no recompute, no copy
  });
});

// --- LLMClassifier fail-open + parse ----------------------------------------

/** Test seam: a classifier whose underlying Claude call throws. */
class ThrowingClassifier extends LLMClassifier {
  protected override async call(): Promise<Anthropic.Message> {
    throw new Error("simulated API failure");
  }
}

/** Test seam: a classifier that returns a response with no tool call. */
class NoToolClassifier extends LLMClassifier {
  protected override async call(): Promise<Anthropic.Message> {
    return { content: [{ type: "text", text: "nope" }] } as unknown as Anthropic.Message;
  }
}

/** Test seam: a classifier returning a forced tool call we control.
 *  Built for the answer [grounded1, transitional, substantive]:
 *  candidates are indices 1 and 2. */
class StubClassifier extends LLMClassifier {
  protected override async call(): Promise<Anthropic.Message> {
    return {
      content: [
        {
          type: "tool_use",
          name: "submit_classification",
          id: "t1",
          input: {
            items: [
              // index 1 = transitional → obvious (clear)
              { index: 1, kind: "obvious", explanation: "" },
              // index 2 = substantive → gk with explanation
              { index: 2, kind: "gk", explanation: "synchrony hypothesis not stated in the notes" },
              // index 99 not a candidate → dropped
              { index: 99, kind: "inference", explanation: "phantom" },
            ],
          },
        },
      ],
      usage: { input_tokens: 200, output_tokens: 80 },
    } as unknown as Anthropic.Message;
  }
}

describe("LLMClassifier fail-open", () => {
  const a = answer([grounded1, transitional, empty, substantive], { confidence: "low", reason: "orig" });

  it("returns the answer UNCHANGED when the API call throws (never throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new ThrowingClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a);
    expect(out).toBe(a); // same reference, fully unchanged
    expect(out.confidence).toBe("low");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails open (unchanged) when the response has no tool call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new NoToolClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a);
    expect(out).toBe(a);
    warn.mockRestore();
  });

  it("returns unchanged with NO API call when there are no candidates", async () => {
    const clean = answer([grounded1, grounded2], { confidence: "high", reason: "orig" });
    const c = new ThrowingClassifier({ apiKey: "test-key" }); // would throw if called
    const out = await c.classify("q", clean);
    expect(out).toBe(clean);
  });
});

describe("LLMClassifier parse", () => {
  it("applies kinds: clears 'obvious', sets gk + explanation, drops unknown indices, recomputes confidence", async () => {
    const a = answer([grounded1, transitional, substantive], { confidence: "low" });
    const c = new StubClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a);

    // index 1 → obvious → cleared.
    expect(out.sentences[1]!.ungrounded).toBeUndefined();
    expect(out.sentences[1]!.explanation).toBeUndefined();
    // index 2 → gk with explanation.
    expect(out.sentences[2]!.ungrounded).toBe("gk");
    expect(out.sentences[2]!.explanation).toBe("synchrony hypothesis not stated in the notes");
    // grounded untouched.
    expect(out.sentences[0]!.ungrounded).toBeUndefined();
    expect(out.sentences[0]!.citations).toHaveLength(1);

    // 1 grounded + 1 flagged → high (flagged <= 1).
    expect(out.confidence).toBe("high");
    // Input not mutated.
    expect(a.sentences[2]!.ungrounded).toBe("inference");
  });

  it("keeps unmentioned candidates flagged (bias against under-flagging)", async () => {
    // empty index 2 is skipped; only 1 and 3 are candidates. Stub mentions both,
    // so test the default by a stub that omits index 3.
    class PartialStub extends LLMClassifier {
      protected override async call(): Promise<Anthropic.Message> {
        return {
          content: [
            {
              type: "tool_use",
              name: "submit_classification",
              id: "t1",
              input: { items: [{ index: 1, kind: "obvious", explanation: "" }] },
            },
          ],
          usage: { input_tokens: 100, output_tokens: 40 },
        } as unknown as Anthropic.Message;
      }
    }
    const a = answer([grounded1, transitional, substantive]); // candidates: 1, 2
    const out = await new PartialStub({ apiKey: "k" }).classify("q", a);
    expect(out.sentences[1]!.ungrounded).toBeUndefined(); // mentioned obvious → cleared
    // Unmentioned candidates KEEP their existing flag (bias against under-flagging).
    expect(out.sentences[2]!.ungrounded).toBe("inference");
  });
});

// --- createClassifier -------------------------------------------------------

describe("createClassifier", () => {
  it("returns a MockClassifier for the mock provider", () => {
    const c = createClassifier({ provider: "mock", model: "claude-haiku-4-5" });
    expect(c).toBeInstanceOf(MockClassifier);
  });

  it("returns an LLMClassifier for anthropic with a key", () => {
    const c = createClassifier({ provider: "anthropic", apiKey: "k", model: "claude-haiku-4-5" });
    expect(c).toBeInstanceOf(LLMClassifier);
  });

  it("throws clearly when anthropic but no apiKey", () => {
    expect(() => createClassifier({ provider: "anthropic", model: "claude-haiku-4-5" })).toThrow(
      /API key/,
    );
  });
});
