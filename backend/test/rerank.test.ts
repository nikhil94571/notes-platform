/* ============================================================
   TESTS — agentic LLM reranking stage. Network-free.
   Covers:
     - MockReranker: keyword-overlap ordering + topK truncation,
     - applyRanking: reorder by relevance, drop relevance 0, place
       omitted (unranked) candidates after ranked ones, set .score,
     - LLMReranker fail-open: a stubbed call that throws returns the
       original top-K unchanged (NEVER throws),
     - createReranker: NoopReranker passthrough when disabled, mock
       reranker for the mock provider, throws on enabled+anthropic+no key.
   ============================================================ */

import { describe, it, expect, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { RetrievedSection, Section, VaultFile } from "../src/types.js";
import {
  applyRanking,
  createReranker,
  LLMReranker,
  MockReranker,
  NoopReranker,
} from "../src/retrieve/rerank.js";

// --- Fixtures ---------------------------------------------------------------

function section(id: string, title: string, md: string): Section {
  return { id, fileId: "f1", cloNum: null, label: id, title, level: 2, md };
}
const file: VaultFile = {
  id: "f1", name: "Neuro", week: 9, splitLevels: [2], splitLevel: null, preMd: "", sections: [], nav: [],
};
function rs(s: Section, score: number): RetrievedSection {
  return { section: s, file, score };
}

const hippocampus = section(
  "s_hipp", "Hippocampus and amnesia",
  "The hippocampus consolidates new declarative memories; bilateral damage prevents the formation of new long-term memories (anterograde amnesia).",
);
const serotonin = section("s_sero", "Serotonin and mood", "Low synaptic serotonin is linked to depressed mood.");
const retina = section("s_ret", "Retina and rods", "Rods in the retina are photoreceptors for dim peripheral vision.");

// Pool in arbitrary hybrid order (score = hybrid score, descending-ish).
const pool: RetrievedSection[] = [rs(retina, 0.9), rs(hippocampus, 0.5), rs(serotonin, 0.3)];

// --- MockReranker -----------------------------------------------------------

describe("MockReranker", () => {
  it("ranks by query/title+md keyword overlap, then truncates to topK", async () => {
    const out = await new MockReranker().rerank(
      "why can't this patient form new memories after hippocampus damage",
      pool,
      { topK: 2 },
    );
    expect(out).toHaveLength(2);
    // hippocampus has the most overlap (memories, hippocampus, form, new, damage).
    expect(out[0]!.section.id).toBe("s_hipp");
    // .score is set to the overlap count (transparent rule).
    expect(out[0]!.score).toBeGreaterThan(out[1]!.score);
  });

  it("breaks ties by original order and never exceeds topK", async () => {
    // A query with zero overlap → all ties at 0 → original order preserved.
    const out = await new MockReranker().rerank("zzz qqq", pool, { topK: 5 });
    expect(out.map((r) => r.section.id)).toEqual(["s_ret", "s_hipp", "s_sero"]);
    expect(out.every((r) => r.score === 0)).toBe(true);
  });
});

// --- applyRanking -----------------------------------------------------------

describe("applyRanking", () => {
  it("reorders by relevance desc, drops relevance 0, sets .score to relevance", () => {
    const rel = new Map([["s_ret", 0], ["s_hipp", 3], ["s_sero", 1]]);
    const out = applyRanking(pool, rel, 6);
    expect(out.map((r) => r.section.id)).toEqual(["s_hipp", "s_sero"]); // retina dropped
    expect(out[0]!.score).toBe(3);
    expect(out[1]!.score).toBe(1);
  });

  it("places omitted (unranked) candidates after ranked ones, before truncation", () => {
    // Only hippocampus ranked; the other two omitted → kept after it.
    const rel = new Map([["s_hipp", 2]]);
    const out = applyRanking(pool, rel, 6);
    expect(out[0]!.section.id).toBe("s_hipp");
    expect(new Set(out.slice(1).map((r) => r.section.id))).toEqual(new Set(["s_ret", "s_sero"]));
  });

  it("truncates to topK after ordering", () => {
    const rel = new Map([["s_ret", 1], ["s_hipp", 3], ["s_sero", 2]]);
    const out = applyRanking(pool, rel, 2);
    expect(out.map((r) => r.section.id)).toEqual(["s_hipp", "s_sero"]);
  });

  it("ties on relevance keep original hybrid order", () => {
    const rel = new Map([["s_ret", 2], ["s_hipp", 2], ["s_sero", 2]]);
    const out = applyRanking(pool, rel, 3);
    expect(out.map((r) => r.section.id)).toEqual(["s_ret", "s_hipp", "s_sero"]);
  });
});

// --- LLMReranker fail-open --------------------------------------------------

/** Test seam: a reranker whose underlying Claude call throws. */
class ThrowingReranker extends LLMReranker {
  protected override async call(): Promise<Anthropic.Message> {
    throw new Error("simulated API failure");
  }
}

/** Test seam: a reranker that returns a response with no tool call. */
class NoToolReranker extends LLMReranker {
  protected override async call(): Promise<Anthropic.Message> {
    return { content: [{ type: "text", text: "nope" }] } as unknown as Anthropic.Message;
  }
}

/** Test seam: a reranker that returns a valid forced tool call we control. */
class StubReranker extends LLMReranker {
  protected override async call(): Promise<Anthropic.Message> {
    return {
      content: [
        {
          type: "tool_use",
          name: "submit_ranking",
          id: "t1",
          input: {
            rankings: [
              { id: "s_hipp", relevance: 3, reason: "directly answers" },
              { id: "s_ret", relevance: 0, reason: "irrelevant" },
              { id: "s_sero", relevance: 1, reason: "tangential" },
            ],
          },
        },
      ],
    } as unknown as Anthropic.Message;
  }
}

describe("LLMReranker fail-open", () => {
  it("returns candidates.slice(0, topK) unchanged when the API call throws (never throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = new ThrowingReranker({ apiKey: "test-key", model: "claude-haiku-4-5" });
    const out = await r.rerank("anything", pool, { topK: 2 });
    expect(out).toEqual(pool.slice(0, 2)); // identical objects, original order + score
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails open when the response has no tool call", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = new NoToolReranker({ apiKey: "test-key", model: "claude-haiku-4-5" });
    const out = await r.rerank("anything", pool, { topK: 3 });
    expect(out).toEqual(pool.slice(0, 3));
    warn.mockRestore();
  });

  it("parses a valid tool call: reorders, drops relevance 0, sets .score", async () => {
    const r = new StubReranker({ apiKey: "test-key", model: "claude-haiku-4-5" });
    const out = await r.rerank("memory question", pool, { topK: 6 });
    expect(out.map((x) => x.section.id)).toEqual(["s_hipp", "s_sero"]); // retina dropped (0)
    expect(out[0]!.score).toBe(3);
    expect(out[1]!.score).toBe(1);
  });
});

// --- createReranker ---------------------------------------------------------

describe("createReranker", () => {
  it("returns a NoopReranker (passthrough top-K) when enabled is false", async () => {
    const r = createReranker({ enabled: false, provider: "anthropic", model: "claude-haiku-4-5" });
    expect(r).toBeInstanceOf(NoopReranker);
    const out = await r.rerank("ignored", pool, { topK: 2 });
    expect(out).toEqual(pool.slice(0, 2));
  });

  it("returns a MockReranker for the mock provider", () => {
    const r = createReranker({ enabled: true, provider: "mock", model: "claude-haiku-4-5" });
    expect(r).toBeInstanceOf(MockReranker);
  });

  it("returns an LLMReranker for anthropic with a key", () => {
    const r = createReranker({ enabled: true, provider: "anthropic", apiKey: "k", model: "claude-haiku-4-5" });
    expect(r).toBeInstanceOf(LLMReranker);
  });

  it("throws clearly when enabled + anthropic but no apiKey", () => {
    expect(() => createReranker({ enabled: true, provider: "anthropic", model: "claude-haiku-4-5" })).toThrow(
      /API key/,
    );
  });
});
