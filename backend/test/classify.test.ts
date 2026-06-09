/* ============================================================
   TESTS — inference-classification (notes-grounded audit) pass.
   Network-free. Covers:
     - candidates: claim-bearing sentences (cited AND uncited, >3 words,
       non-heading), real indices, skips empty/short/heading,
     - MockClassifier: an application-lead sentence is flagged inference
       even WITH a citation (citation preserved); a faithful cited
       restatement is not flagged; a transitional fragment is not flagged;
       confidence recomputed,
     - recomputeConfidence: grounded = cited AND not flagged; flagged
       includes cited-but-flagged; all-grounded → high, +1 flag → high,
       moderate share → medium, dominating → low, nothing grounded → low,
     - applyClassification/LLMClassifier stub: a flag on a cited index sets
       ungrounded + KEEPS citations; omitted candidates end up unflagged
       (cleared),
     - LLMClassifier fail-open: a stub that throws (or returns no tool call)
       returns the answer UNCHANGED and NEVER throws,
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
  type SourceNote,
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
// A faithful CITED restatement of the notes — should NOT be flagged.
const citedRestatement: AnswerSentence = {
  text: "Episodic-like memory in animals involves what, where, and when.",
  citations: [cite("W11·C4", "episodic-like memory: what, where, when")],
};
// An application/conclusion sentence that ALSO cites the concept — should be
// flagged inference, and its citation preserved.
const citedApplication: AnswerSentence = {
  text: "The mouse is demonstrating episodic-like memory because it recalls what, where, and when.",
  citations: [cite("W11·C4", "episodic-like memory: what, where, when")],
};
// A short transitional fragment — should NOT be flagged (too short to bear a claim).
const transitional: AnswerSentence = {
  text: "the problem",
  citations: [],
};
// An uncited application conclusion — flagged inference by the mock rule.
const uncitedApplication: AnswerSentence = {
  text: "Therefore the patient's deficit maps onto the hippocampus.",
  citations: [],
};
const heading: AnswerSentence = { text: "# Memory and Language", citations: [] }; // skipped
const empty: AnswerSentence = { text: "", citations: [] }; // skipped

const NO_SOURCES: SourceNote[] = [];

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
  it("includes cited AND uncited claim-bearing sentences, skips empty/heading/short, real indices", () => {
    // 0 grounded(cited), 1 empty, 2 heading, 3 transitional(short), 4 uncited-application.
    const a = answer([grounded1, empty, heading, transitional, uncitedApplication]);
    const c = candidates(a);
    expect(c.map((x) => x.index)).toEqual([0, 4]);
  });

  it("treats a cited application sentence as a candidate", () => {
    const a = answer([citedApplication]);
    expect(candidates(a).map((x) => x.index)).toEqual([0]);
  });
});

// --- recomputeConfidence ----------------------------------------------------

describe("recomputeConfidence", () => {
  it("all-grounded → high", () => {
    const r = recomputeConfidence([grounded1, grounded2]);
    expect(r.confidence).toBe("high");
  });

  it("a cited-but-flagged sentence does NOT count as grounded", () => {
    const flaggedCited: AnswerSentence = { ...citedApplication, ungrounded: "inference" };
    // 1 grounded + 1 flagged → high (flagged <= 1).
    const r = recomputeConfidence([grounded1, flaggedCited]);
    expect(r.confidence).toBe("high");
    expect(r.reason).toMatch(/1 minor inference/);
  });

  it("moderate share → medium", () => {
    const flag = (): AnswerSentence => ({ text: "x", citations: [], ungrounded: "inference" });
    // 3 grounded, 2 flagged → share 0.4 → medium.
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
  it("flags a cited application sentence as inference and PRESERVES its citation", async () => {
    const a = answer([citedRestatement, citedApplication, grounded1]);
    const out = await new MockClassifier().classify("q", a, NO_SOURCES);

    // citedApplication ("The mouse is demonstrating …") → flagged inference,
    // citation kept.
    expect(out.sentences[1]!.ungrounded).toBe("inference");
    expect(out.sentences[1]!.citations).toHaveLength(1);
    expect(out.sentences[1]!.explanation).toMatch(/beyond the notes/);

    // Faithful cited restatement → not flagged, citation intact.
    expect(out.sentences[0]!.ungrounded).toBeUndefined();
    expect(out.sentences[0]!.citations).toHaveLength(1);

    // Other grounded sentence → untouched.
    expect(out.sentences[2]!.ungrounded).toBeUndefined();
    expect(out.sentences[2]!.citations).toHaveLength(1);

    // Confidence recomputed: 2 grounded + 1 flagged → high (flagged <= 1).
    expect(out.confidence).toBe("high");
  });

  it("does not flag a short transitional fragment", async () => {
    // transitional is 2 words → not even a candidate, never flagged.
    const a = answer([grounded1, transitional]);
    const out = await new MockClassifier().classify("q", a, NO_SOURCES);
    expect(out.sentences[1]!.ungrounded).toBeUndefined();
  });

  it("does not mutate the input answer", async () => {
    const a = answer([citedApplication]);
    await new MockClassifier().classify("q", a, NO_SOURCES);
    expect(a.sentences[0]!.ungrounded).toBeUndefined(); // original untouched
  });

  it("returns the answer unchanged when there are no candidates", async () => {
    const a = answer([empty, heading, transitional], { confidence: "high", reason: "orig" });
    const out = await new MockClassifier().classify("q", a, NO_SOURCES);
    expect(out).toBe(a); // same reference — no candidates, no copy
  });
});

// --- LLMClassifier fail-open + apply ----------------------------------------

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

/** Test seam: a forced tool call we control.
 *  Built for [citedRestatement, citedApplication, uncitedApplication]:
 *  candidates are 0, 1, 2. Flags index 1 (cited application) as inference. */
class StubClassifier extends LLMClassifier {
  protected override async call(): Promise<Anthropic.Message> {
    return {
      content: [
        {
          type: "tool_use",
          name: "submit_flags",
          id: "t1",
          input: {
            flags: [
              { index: 1, kind: "inference", explanation: "applies the concept to a new animal" },
              { index: 99, kind: "gk", explanation: "phantom — not a candidate" },
            ],
          },
        },
      ],
      usage: { input_tokens: 200, output_tokens: 60 },
    } as unknown as Anthropic.Message;
  }
}

describe("LLMClassifier fail-open", () => {
  const a = answer([grounded1, citedApplication, empty, uncitedApplication], {
    confidence: "low",
    reason: "orig",
  });

  it("returns the answer UNCHANGED when the API call throws (never throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new ThrowingClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a, NO_SOURCES);
    expect(out).toBe(a); // same reference, fully unchanged
    expect(out.confidence).toBe("low");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails open (unchanged) when the response has no tool call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new NoToolClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a, NO_SOURCES);
    expect(out).toBe(a);
    warn.mockRestore();
  });

  it("returns unchanged with NO API call when there are no candidates", async () => {
    const clean = answer([empty, heading], { confidence: "high", reason: "orig" });
    const c = new ThrowingClassifier({ apiKey: "test-key" }); // would throw if called
    const out = await c.classify("q", clean, NO_SOURCES);
    expect(out).toBe(clean);
  });
});

describe("LLMClassifier apply", () => {
  it("flags a cited index (keeps citations), drops phantom indices, clears omitted candidates, recomputes", async () => {
    const a = answer([citedRestatement, citedApplication, uncitedApplication], {
      confidence: "low",
    });
    const c = new StubClassifier({ apiKey: "test-key" });
    const out = await c.classify("q", a, NO_SOURCES);

    // index 1 → flagged inference, citation PRESERVED.
    expect(out.sentences[1]!.ungrounded).toBe("inference");
    expect(out.sentences[1]!.explanation).toBe("applies the concept to a new animal");
    expect(out.sentences[1]!.citations).toHaveLength(1);

    // index 0 (candidate, omitted by the model) → cleared/grounded.
    expect(out.sentences[0]!.ungrounded).toBeUndefined();
    expect(out.sentences[0]!.citations).toHaveLength(1);

    // index 2 (candidate, omitted) → cleared/grounded (uncited, no flag).
    expect(out.sentences[2]!.ungrounded).toBeUndefined();

    // 2 grounded (0,2) + 1 flagged (1) → high (flagged <= 1).
    expect(out.confidence).toBe("high");
    // Input not mutated.
    expect(a.sentences[1]!.ungrounded).toBeUndefined();
  });

  it("clears a pre-existing flag on an omitted candidate", async () => {
    // A candidate the engine pre-flagged but the model omits → cleared.
    class EmptyStub extends LLMClassifier {
      protected override async call(): Promise<Anthropic.Message> {
        return {
          content: [{ type: "tool_use", name: "submit_flags", id: "t1", input: { flags: [] } }],
          usage: { input_tokens: 80, output_tokens: 10 },
        } as unknown as Anthropic.Message;
      }
    }
    const preFlagged: AnswerSentence = { ...uncitedApplication, ungrounded: "inference" };
    const a = answer([grounded1, preFlagged]); // candidates: 0, 1
    const out = await new EmptyStub({ apiKey: "k" }).classify("q", a, NO_SOURCES);
    expect(out.sentences[1]!.ungrounded).toBeUndefined(); // omitted → cleared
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
