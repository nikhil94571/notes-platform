/* ============================================================
   TESTS — multi-question query decomposition + plan orchestration.
   Network-free. Covers:
     - isMultiPart: single Q false; multi-question exam true;
       "Question 4 … Question 5 …" true; Part A/B true,
     - MockDecomposer: marker-split, ?-split, single-question fallback,
     - planRetrieve (INJECTED fakes): single path returns the single-query
       result; multi path unions across subqueries, dedupes by section id
       (keeping the highest score), respects multiMaxTotal, and surfaces a
       section that ONLY one subquery finds (the whole point),
     - mergeRoundRobin: interleave + dedupe-by-highest-score + cap,
     - LLMDecomposer fail-open: a stubbed call that throws returns [question].
   ============================================================ */

import { describe, it, expect, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type { RetrievedSection, Section, VaultFile } from "../src/types.js";
import type { Reranker } from "../src/retrieve/rerank.js";
import {
  createDecomposer,
  isMultiPart,
  LLMDecomposer,
  MockDecomposer,
  mergeRoundRobin,
  planRetrieve,
  type Decomposer,
  type PlanDeps,
} from "../src/retrieve/plan.js";

// --- Fixtures ---------------------------------------------------------------

function section(id: string, title: string, md = ""): Section {
  return { id, fileId: "f1", cloNum: null, label: id, title, level: 2, md };
}
const file: VaultFile = {
  id: "f1", name: "Neuro", week: 9, splitLevels: [2], splitLevel: null, preMd: "", sections: [], nav: [],
};
function rs(s: Section, score: number): RetrievedSection {
  return { section: s, file, score };
}

// --- isMultiPart ------------------------------------------------------------

describe("isMultiPart", () => {
  it("is false for a normal single question", () => {
    expect(isMultiPart("Which cortex region guides movement around obstacles?")).toBe(false);
  });

  it("is false for a single question with one trailing ?", () => {
    expect(isMultiPart("Explain how the SCN regulates circadian rhythm and jet lag?")).toBe(false);
  });

  it("is true for a 5-question exam (≥2 question marks)", () => {
    const exam =
      "Which cortex region avoids objects when reaching? " +
      "What drives hypovolemic thirst? " +
      "How does the SCN cause jet lag? " +
      "Is schizophrenia neurodevelopmental? " +
      "How do mice encode place and time?";
    expect(isMultiPart(exam)).toBe(true);
  });

  it('is true for "Question 4 … Question 5 …" markers', () => {
    const q =
      "Question 4. Describe the premotor cortex role in guiding movement around obstacles. " +
      "Question 5. Explain hypovolemic thirst and its mechanism.";
    expect(isMultiPart(q)).toBe(true);
  });

  it("is true for Part A / Part B markers", () => {
    expect(isMultiPart("Part A: define the SCN. Part B: explain jet lag.")).toBe(true);
  });
});

// --- MockDecomposer ---------------------------------------------------------

describe("MockDecomposer", () => {
  it("splits on Question N markers into one piece per marker", async () => {
    const q =
      "Question 4. Premotor cortex and object avoidance. " +
      "Question 5. Hypovolemic thirst mechanism. " +
      "Question 6. SCN and jet lag.";
    const out = await new MockDecomposer().decompose(q);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/Question 4/i);
    expect(out[1]).toMatch(/Question 5/i);
    expect(out[2]).toMatch(/Question 6/i);
  });

  it("splits on ? when there are no Question markers", async () => {
    const out = await new MockDecomposer().decompose(
      "What guides reaching around obstacles? What drives thirst? How does jet lag arise?",
    );
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/obstacles\?$/);
  });

  it("falls back to [question] for a single question", async () => {
    const single = "Which cortex region avoids objects when reaching?";
    expect(await new MockDecomposer().decompose(single)).toEqual([single]);
  });
});

// --- mergeRoundRobin --------------------------------------------------------

describe("mergeRoundRobin", () => {
  it("interleaves per-query lists, dedupes by id keeping the highest score, caps", () => {
    const a = section("a", "A");
    const b = section("b", "B");
    const c = section("c", "C");
    // a appears in both lists, with a higher score in list 2.
    const list1 = [rs(a, 1), rs(b, 2)];
    const list2 = [rs(a, 9), rs(c, 3)];
    const out = mergeRoundRobin([list1, list2], 10);
    // Round-robin: list1[0]=a (emitted), list2[0]=a (dup, skipped),
    // list1[1]=b, list2[1]=c.
    expect(out.map((r) => r.section.id)).toEqual(["a", "b", "c"]);
    // a's score is the HIGHEST across both lists (9, not 1).
    expect(out.find((r) => r.section.id === "a")!.score).toBe(9);
  });

  it("respects the cap", () => {
    const lists = [
      [rs(section("a", "A"), 1), rs(section("b", "B"), 1)],
      [rs(section("c", "C"), 1), rs(section("d", "D"), 1)],
    ];
    const out = mergeRoundRobin(lists, 2);
    expect(out).toHaveLength(2);
    expect(out.map((r) => r.section.id)).toEqual(["a", "c"]);
  });
});

// --- planRetrieve (injected fakes) ------------------------------------------

/** Passthrough reranker: returns candidates.slice(0, topK), score untouched. */
const passthroughReranker: Reranker = {
  name: "passthrough",
  async rerank(_q, candidates, opts) {
    return candidates.slice(0, opts.topK);
  },
};

/** A decomposer that returns a fixed list, regardless of input. */
function stubDecomposer(queries: string[]): Decomposer {
  return { name: "stub", decompose: async () => queries };
}

/** Per-query canned pools, keyed by subquery string. */
function cannedPool(map: Record<string, RetrievedSection[]>): (q: string) => Promise<RetrievedSection[]> {
  return async (q: string) => map[q] ?? [];
}

function baseDeps(over: Partial<PlanDeps>): PlanDeps {
  return {
    retrievePool: async () => [],
    reranker: passthroughReranker,
    decomposer: stubDecomposer(["x"]),
    rerank: true,
    singleTopK: 6,
    singleMaxK: 12,
    multiPerQuery: 3,
    multiMaxTotal: 24,
    ...over,
  };
}

describe("planRetrieve — single path", () => {
  it("returns the single-query result for a normal question", async () => {
    const premotor = section("s_premotor", "Premotor cortex");
    const single = "Which cortex region avoids objects when reaching?";
    const deps = baseDeps({
      retrievePool: cannedPool({ [single]: [rs(premotor, 5)] }),
    });
    const out = await planRetrieve(single, [], deps);
    expect(out.map((r) => r.section.id)).toEqual(["s_premotor"]);
  });

  it("falls back to the single path when decompose yields only 1 query", async () => {
    // Multi-part-looking prompt, but the decomposer returns a single query.
    const multiLooking = "What is X? Also what is Y?";
    const whole = section("s_whole", "Whole");
    const deps = baseDeps({
      decomposer: stubDecomposer(["just one"]),
      retrievePool: cannedPool({ [multiLooking]: [rs(whole, 4)] }),
    });
    const out = await planRetrieve(multiLooking, [], deps);
    // Single path uses the ORIGINAL question for retrievePool, not "just one".
    expect(out.map((r) => r.section.id)).toEqual(["s_whole"]);
  });
});

describe("planRetrieve — multi path", () => {
  // Five exam-style subqueries; each surfaces its own section, and Q4 surfaces
  // the "premotor cortex" section that the single (combined) retrieval misses.
  const premotor = section("s_premotor", "Premotor cortex / parietal movement guidance");
  const thirst = section("s_thirst", "Hypovolemic thirst");
  const scn = section("s_scn", "SCN and jet lag");
  const schiz = section("s_schiz", "Schizophrenia neurodevelopment");
  const memory = section("s_memory", "Place and time cells");
  const shared = section("s_shared", "Shared overview section");

  const examPrompt =
    "Question 4. Which cortex region avoids objects when reaching? " +
    "Question 5. What drives hypovolemic thirst? " +
    "Question 6. How does the SCN cause jet lag? " +
    "Question 7. Is schizophrenia neurodevelopmental? " +
    "Question 8. How do mice encode place and time?";

  const subqueries = [
    "premotor cortex object avoidance",
    "hypovolemic thirst",
    "SCN jet lag",
    "schizophrenia neurodevelopment",
    "mouse place time memory",
  ];

  function multiDeps(over: Partial<PlanDeps> = {}): PlanDeps {
    return baseDeps({
      decomposer: stubDecomposer(subqueries),
      retrievePool: cannedPool({
        // Every subquery also surfaces a shared section, plus its unique one.
        [subqueries[0]!]: [rs(premotor, 5), rs(shared, 1)],
        [subqueries[1]!]: [rs(thirst, 5), rs(shared, 2)],
        [subqueries[2]!]: [rs(scn, 5), rs(shared, 1)],
        [subqueries[3]!]: [rs(schiz, 5), rs(shared, 1)],
        [subqueries[4]!]: [rs(memory, 5), rs(shared, 1)],
      }),
      ...over,
    });
  }

  it("unions across subqueries — every question gets representation", async () => {
    const out = await planRetrieve(examPrompt, [], multiDeps());
    const ids = new Set(out.map((r) => r.section.id));
    expect(ids).toContain("s_premotor"); // the previously-missed Q4 section
    expect(ids).toContain("s_thirst");
    expect(ids).toContain("s_scn");
    expect(ids).toContain("s_schiz");
    expect(ids).toContain("s_memory");
  });

  it("surfaces a section only ONE subquery finds (the whole point)", async () => {
    // Premotor is found ONLY by subquery 0; it must still reach the union.
    const out = await planRetrieve(examPrompt, [], multiDeps());
    expect(out.map((r) => r.section.id)).toContain("s_premotor");
  });

  it("dedupes the shared section by id, keeping its highest score (2)", async () => {
    const out = await planRetrieve(examPrompt, [], multiDeps());
    const sharedHits = out.filter((r) => r.section.id === "s_shared");
    expect(sharedHits).toHaveLength(1); // deduped
    expect(sharedHits[0]!.score).toBe(2); // highest across subqueries
  });

  it("respects multiMaxTotal", async () => {
    const out = await planRetrieve(examPrompt, [], multiDeps({ multiMaxTotal: 3 }));
    expect(out).toHaveLength(3);
  });

  it("round-robin order gives each question a slot before any long tail", async () => {
    // With cap 5, the first slot of each of the 5 subqueries (its unique
    // section) should be present — the shared tail is squeezed out.
    const out = await planRetrieve(examPrompt, [], multiDeps({ multiMaxTotal: 5 }));
    expect(new Set(out.map((r) => r.section.id))).toEqual(
      new Set(["s_premotor", "s_thirst", "s_scn", "s_schiz", "s_memory"]),
    );
  });
});

// --- LLMDecomposer fail-open ------------------------------------------------

/** Test seam: a decomposer whose underlying Claude call throws. */
class ThrowingDecomposer extends LLMDecomposer {
  protected override async call(): Promise<Anthropic.Message> {
    throw new Error("simulated API failure");
  }
}

/** Test seam: a decomposer returning a valid forced tool call we control. */
class StubLLMDecomposer extends LLMDecomposer {
  protected override async call(): Promise<Anthropic.Message> {
    return {
      content: [
        {
          type: "tool_use",
          name: "submit_queries",
          id: "t1",
          input: { queries: ["premotor cortex object avoidance", "hypovolemic thirst", "  ", ""] },
        },
      ],
    } as unknown as Anthropic.Message;
  }
}

describe("LLMDecomposer", () => {
  it("fails open to [question] when the API call throws (never throws)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const d = new ThrowingDecomposer({ apiKey: "test-key", model: "claude-haiku-4-5" });
    const out = await d.decompose("Q4? Q5?");
    expect(out).toEqual(["Q4? Q5?"]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("parses a valid tool call, trimming + dropping empty queries", async () => {
    const d = new StubLLMDecomposer({ apiKey: "test-key", model: "claude-haiku-4-5" });
    const out = await d.decompose("anything");
    expect(out).toEqual(["premotor cortex object avoidance", "hypovolemic thirst"]);
  });
});

// --- createDecomposer -------------------------------------------------------

describe("createDecomposer", () => {
  it("returns a MockDecomposer for the mock provider", () => {
    const d = createDecomposer({ provider: "mock", model: "claude-haiku-4-5" });
    expect(d).toBeInstanceOf(MockDecomposer);
  });

  it("returns an LLMDecomposer for anthropic with a key", () => {
    const d = createDecomposer({ provider: "anthropic", apiKey: "k", model: "claude-haiku-4-5" });
    expect(d).toBeInstanceOf(LLMDecomposer);
  });

  it("throws clearly when anthropic but no apiKey", () => {
    expect(() => createDecomposer({ provider: "anthropic", model: "claude-haiku-4-5" })).toThrow(/API key/);
  });
});
