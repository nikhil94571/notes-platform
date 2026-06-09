/* ============================================================
   TESTS — strict-review (verification) pass. Network-free.
   Covers:
     - MockReviewer: grounded→supported, ungrounded→partial,
       correct supported/total counts, valid indices,
     - claimBearing: only citation/ungrounded sentences, real indices,
     - LLMReviewer fail-open: a stubbed call that throws (or returns no
       tool call) yields the safe shape and NEVER throws; a valid stub
       parses into verdicts,
     - createReviewer: MockReviewer for mock, LLMReviewer for anthropic
       with a key, throws on anthropic with no key.
   ============================================================ */

import { describe, it, expect, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { AnswerResult, AnswerSentence, Citation } from "../src/types.js";
import {
  claimBearing,
  createReviewer,
  LLMReviewer,
  MockReviewer,
} from "../src/answer/review.js";

// --- Fixtures ---------------------------------------------------------------

function cite(label: string, text: string): Citation {
  return { sectionId: "s1", fileId: "f1", label, citedText: text, startChar: 0, endChar: text.length };
}

const grounded1: AnswerSentence = {
  text: "The hippocampus indexes memories rather than permanently storing them.",
  citations: [cite("W9·C2", "the hippocampus acts as an index, not a long-term store")],
};
const grounded2: AnswerSentence = {
  text: "Bilateral hippocampal damage causes anterograde amnesia.",
  citations: [cite("W9·C2", "bilateral damage prevents new long-term memories")],
};
const ungrounded: AnswerSentence = {
  text: "This is broadly consistent with the standard consolidation model.",
  citations: [],
  ungrounded: "gk",
};
const connective: AnswerSentence = { text: "", citations: [] }; // skipped

function answer(sentences: AnswerSentence[]): AnswerResult {
  return {
    mode: "full",
    sentences,
    confidence: "high",
    reason: "test",
    sources: 1,
    retrieved: [],
  };
}

// --- claimBearing -----------------------------------------------------------

describe("claimBearing", () => {
  it("selects citation/ungrounded sentences with real indices, skips empty fragments", () => {
    const a = answer([grounded1, connective, ungrounded, grounded2]);
    const claims = claimBearing(a);
    expect(claims.map((c) => c.index)).toEqual([0, 2, 3]); // index 1 (empty) skipped
  });
});

// --- MockReviewer -----------------------------------------------------------

describe("MockReviewer", () => {
  it("marks grounded→supported, ungrounded→partial, with correct counts", async () => {
    const a = answer([grounded1, ungrounded, grounded2]);
    const r = await new MockReviewer().review("q", a);
    expect(r.total).toBe(3);
    expect(r.supported).toBe(2);
    expect(r.sentences).toHaveLength(3);
    const byIndex = new Map(r.sentences.map((s) => [s.index, s]));
    expect(byIndex.get(0)!.verdict).toBe("supported");
    expect(byIndex.get(1)!.verdict).toBe("partial");
    expect(byIndex.get(1)!.note).toBe("unverified inference");
    expect(byIndex.get(2)!.verdict).toBe("supported");
    expect(r.summary).toBe("2/3 claims verified (mock)");
  });

  it("emits only valid indices into answer.sentences (skips empty fragments)", async () => {
    const a = answer([grounded1, connective, ungrounded]);
    const r = await new MockReviewer().review("q", a);
    expect(r.total).toBe(2);
    expect(r.sentences.map((s) => s.index)).toEqual([0, 2]);
    for (const s of r.sentences) {
      expect(a.sentences[s.index]).toBeDefined();
    }
  });

  it("handles an answer with no claims (0/0)", async () => {
    const r = await new MockReviewer().review("q", answer([connective]));
    expect(r).toMatchObject({ total: 0, supported: 0, sentences: [] });
    expect(r.summary).toBe("0/0 claims verified (mock)");
  });
});

// --- LLMReviewer fail-open + parse ------------------------------------------

/** Test seam: a reviewer whose underlying Claude call throws. */
class ThrowingReviewer extends LLMReviewer {
  protected override async call(): Promise<Anthropic.Message> {
    throw new Error("simulated API failure");
  }
}

/** Test seam: a reviewer that returns a response with no tool call. */
class NoToolReviewer extends LLMReviewer {
  protected override async call(): Promise<Anthropic.Message> {
    return { content: [{ type: "text", text: "nope" }] } as unknown as Anthropic.Message;
  }
}

/** Test seam: a reviewer that returns a valid forced tool call we control. */
class StubReviewer extends LLMReviewer {
  protected override async call(): Promise<Anthropic.Message> {
    return {
      content: [
        {
          type: "tool_use",
          name: "submit_review",
          id: "t1",
          input: {
            reviews: [
              { index: 0, verdict: "supported", note: "" },
              { index: 2, verdict: "partial", note: "overreaches the source" },
              // index 99 is not a claim we sent → must be dropped.
              { index: 99, verdict: "unsupported", note: "phantom" },
            ],
            summary: "Mostly faithful with one overreach.",
          },
        },
      ],
      usage: { input_tokens: 120, output_tokens: 60 },
    } as unknown as Anthropic.Message;
  }
}

describe("LLMReviewer fail-open", () => {
  const a = answer([grounded1, connective, ungrounded]); // claims at index 0, 2

  it("returns the safe shape when the API call throws (never throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = new ThrowingReviewer({ apiKey: "test-key" });
    const out = await r.review("q", a);
    expect(out.sentences).toEqual([]);
    expect(out.supported).toBe(0);
    expect(out.total).toBe(2); // claim count preserved
    expect(out.summary).toBe("Review unavailable.");
    expect(out.usage).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails open when the response has no tool call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = new NoToolReviewer({ apiKey: "test-key" });
    const out = await r.review("q", a);
    expect(out.summary).toBe("Review unavailable.");
    expect(out.total).toBe(2);
    warn.mockRestore();
  });

  it("parses a valid tool call: maps verdicts, drops unknown indices, sets usage", async () => {
    const r = new StubReviewer({ apiKey: "test-key" });
    const out = await r.review("q", a);
    expect(out.sentences.map((s) => s.index)).toEqual([0, 2]); // index 99 dropped
    expect(out.supported).toBe(1);
    expect(out.total).toBe(2);
    expect(out.sentences[1]!.note).toBe("overreaches the source");
    expect(out.summary).toBe("Mostly faithful with one overreach.");
    expect(out.usage?.inputTokens).toBe(120);
    expect(out.usage?.estimatedCostUsd).toBeGreaterThan(0);
  });
});

// --- createReviewer ---------------------------------------------------------

describe("createReviewer", () => {
  it("returns a MockReviewer for the mock provider", () => {
    const r = createReviewer({ provider: "mock", model: "claude-sonnet-4-6" });
    expect(r).toBeInstanceOf(MockReviewer);
  });

  it("returns an LLMReviewer for anthropic with a key", () => {
    const r = createReviewer({ provider: "anthropic", apiKey: "k", model: "claude-sonnet-4-6" });
    expect(r).toBeInstanceOf(LLMReviewer);
  });

  it("throws clearly when anthropic but no apiKey", () => {
    expect(() => createReviewer({ provider: "anthropic", model: "claude-sonnet-4-6" })).toThrow(
      /API key/,
    );
  });
});
