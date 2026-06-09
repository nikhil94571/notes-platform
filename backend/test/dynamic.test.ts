/* Tests for the two recent tweaks: dynamic rerank count (floor + top-tier
   extension, capped) and flexible CLO heading detection. */
import { describe, it, expect } from "vitest";
import { applyRanking } from "../src/retrieve/rerank.js";
import { parseSectionTitle } from "../src/ingest/markdown.js";
import type { RetrievedSection } from "../src/types.js";

function cands(n: number): RetrievedSection[] {
  return Array.from({ length: n }, (_, i) => ({
    section: { id: "c" + i, fileId: "f", cloNum: null, label: "", title: "", level: 1, md: "" },
    file: { id: "f", name: "f", week: null, splitLevels: [], splitLevel: null, preMd: "", sections: [], nav: [] },
    score: 0,
  }));
}
const rel = (m: Record<string, number>) => new Map(Object.entries(m));

describe("applyRanking — dynamic count", () => {
  const c = cands(10);
  const opts = { maxK: 12, scaleMax: 5 };

  it("extends past the floor to keep all top-tier (5) sections", () => {
    const m = rel({ c0: 5, c1: 5, c2: 5, c3: 5, c4: 5, c5: 5, c6: 5, c7: 5, c8: 2, c9: 1 });
    expect(applyRanking(c, m, 6, opts)).toHaveLength(8); // 8 fives > floor 6
  });

  it("keeps exactly the floor when few are top-tier", () => {
    const m = rel({ c0: 5, c1: 5, c2: 5, c3: 4, c4: 3, c5: 2, c6: 1, c7: 1, c8: 1, c9: 1 });
    expect(applyRanking(c, m, 6, opts)).toHaveLength(6); // only 3 fives → floor wins
  });

  it("caps at maxK even when many are top-tier", () => {
    const allFive = rel(Object.fromEntries(c.map((_, i) => ["c" + i, 5])));
    expect(applyRanking(c, allFive, 6, { maxK: 8, scaleMax: 5 })).toHaveLength(8);
  });

  it("drops relevance-0 sections", () => {
    const m = rel({ c0: 5, c1: 0, c2: 4, c3: 0, c4: 3 });
    const out = applyRanking(c, m, 6, opts);
    expect(out.every((r) => r.section.id !== "c1" && r.section.id !== "c3")).toBe(true);
  });

  it("with no opts behaves as a plain truncate-to-topK", () => {
    const m = rel(Object.fromEntries(c.map((_, i) => ["c" + i, 5])));
    expect(applyRanking(c, m, 6)).toHaveLength(6);
  });
});

describe("parseSectionTitle — flexible CLO detection", () => {
  const cases: Array<[string, number | null, string]> = [
    ["CLO 17: Title", 17, "Title"],
    ["clo 17 Title", 17, "Title"],
    ["CLO: 17 Title", 17, "Title"],
    ["CLO#17 Title", 17, "Title"],
    ["CLO17. Title", 17, "Title"],
    ["C.L.O 17 Title", 17, "Title"],
    ["CLOs 3–5: Anatomy", 3, "Anatomy"], // plural + en-dash range → first number
    ["Photosynthesis", null, "Photosynthesis"], // not a CLO
    ["CLOSE encounters", null, "CLOSE encounters"], // no false positive
  ];
  for (const [raw, cloNum, title] of cases) {
    it(`"${raw}" → cloNum=${cloNum}`, () => {
      const p = parseSectionTitle(raw);
      expect(p.cloNum).toBe(cloNum);
      expect(p.title).toBe(title);
    });
  }
});
