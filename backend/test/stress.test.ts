/* ============================================================
   STRESS / EDGE-CASE TESTS — ingest + chunk + retrieve.
   Pure, in-process, no network: exercises buildFile / previewSplit /
   detectSplitLevel / splitByLevel / parseSectionTitle and retrieve()
   against large, malformed, unicode, and adversarial inputs.
   ============================================================ */

import { describe, expect, it } from "vitest";

import { buildFile, previewSplit } from "../src/ingest/chunker.js";
import {
  detectSplitLevel,
  splitByLevel,
  parseSectionTitle,
  headingLevelsPresent,
} from "../src/ingest/markdown.js";
import { retrieve } from "../src/retrieve/retriever.js";

// ---------------------------------------------------------------
// Large file: 500 `## CLO N: …` sections.
// ---------------------------------------------------------------
describe("buildFile — large file (500 CLO sections)", () => {
  function makeBig(n: number): string {
    const parts: string[] = ["# Big Banner\n\nIntro paragraph before any CLO.\n"];
    for (let i = 1; i <= n; i++) {
      parts.push(
        `## CLO ${i}: Topic ${i}\n\nThis is the body paragraph for topic number ${i}. ` +
          `It mentions serotonin, hippocampus, retina and other terms so the retriever has signal.\n`,
      );
    }
    return parts.join("\n");
  }

  const md = makeBig(500);
  const file = buildFile({ name: "Big note", week: 4, md });

  it("produces exactly 500 sections with correct CLO labels/titles", () => {
    expect(file.sections.length).toBe(500);
    expect(file.splitLevel).toBe(2);
    // Pre-heading banner is captured as preMd, not a section.
    expect(file.preMd).toContain("Intro paragraph before any CLO");

    const first = file.sections[0]!;
    expect(first.cloNum).toBe(1);
    expect(first.label).toBe("C1");
    expect(first.title).toBe("Topic 1");

    const last = file.sections[499]!;
    expect(last.cloNum).toBe(500);
    expect(last.label).toBe("C500");
    expect(last.title).toBe("Topic 500");
  });

  it("retrieve returns <= topK and completes quickly", () => {
    const t0 = performance.now();
    const results = retrieve("serotonin hippocampus topic", [file], { topK: 6 });
    const ms = performance.now() - t0;

    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeLessThanOrEqual(6);
    // 500 sections is trivial for BM25; assert it is well under ~500ms.
    expect(ms).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------
// No headings → whole-file fallback.
// ---------------------------------------------------------------
describe("buildFile — no headings (wall of text)", () => {
  const md =
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(40) +
    "\n\nNo headings appear anywhere in this document at all.";
  const file = buildFile({ name: "Flat note", md });

  it("yields exactly 1 whole-file section and splitLevel null", () => {
    expect(file.splitLevel).toBeNull();
    expect(file.sections.length).toBe(1);
    expect(detectSplitLevel(md)).toBeNull();

    const only = file.sections[0]!;
    expect(only.cloNum).toBeNull();
    expect(only.label).toBe("§1");
    expect(only.title).toBe("Flat note");
    expect(only.md.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------
// Mixed heading levels: H1 banner + H2 CLOs + H3 subheadings.
// ---------------------------------------------------------------
describe("buildFile — mixed heading levels (H1/H2/H3)", () => {
  const md = [
    "# Week 5 Banner",
    "",
    "Some intro under the banner.",
    "",
    "## CLO 1: Alpha",
    "",
    "Alpha body text.",
    "",
    "### Alpha subpoint",
    "",
    "A nested H3 that must stay inside the Alpha section body.",
    "",
    "## CLO 2: Beta",
    "",
    "Beta body text.",
    "",
    "### Beta subpoint",
    "",
    "Another nested H3 inside Beta.",
  ].join("\n");

  it("detects the CLO level (H2) and keeps H3s inside their section", () => {
    expect(detectSplitLevel(md)).toBe(2);

    const file = buildFile({ name: "Mixed note", md });
    expect(file.splitLevel).toBe(2);
    // Two H2 CLOs → two sections (H1 banner is preMd, H3s nested in bodies).
    expect(file.sections.length).toBe(2);

    const [a, b] = file.sections;
    expect(a!.title).toBe("Alpha");
    expect(a!.md).toContain("### Alpha subpoint");
    expect(a!.md).toContain("must stay inside the Alpha section body");
    expect(a!.md).not.toContain("Beta body text");

    expect(b!.title).toBe("Beta");
    expect(b!.md).toContain("### Beta subpoint");
  });
});

// ---------------------------------------------------------------
// Plural CLO range with en-dash: `## CLOs 3–5: Anatomy`.
// ---------------------------------------------------------------
describe("parseSectionTitle / buildFile — plural CLO range", () => {
  it("parses `CLOs 3–5: Anatomy` → cloNum 3, title Anatomy", () => {
    const parsed = parseSectionTitle("CLOs 3–5: Anatomy");
    expect(parsed.cloNum).toBe(3);
    expect(parsed.title).toBe("Anatomy");
  });

  it("buildFile labels a plural-range section C3", () => {
    const md = "## CLOs 3–5: Anatomy\n\nThe body about anatomy.";
    const file = buildFile({ name: "Range note", md });
    expect(file.sections.length).toBe(1);
    const s = file.sections[0]!;
    expect(s.cloNum).toBe(3);
    expect(s.label).toBe("C3");
    expect(s.title).toBe("Anatomy");
  });
});

// ---------------------------------------------------------------
// Headings but no CLO label → split by H2, cloNum null, §1/§2.
// ---------------------------------------------------------------
describe("buildFile — headings without CLO labels", () => {
  const md = [
    "## Photosynthesis",
    "",
    "Plants convert light to chemical energy.",
    "",
    "## Respiration",
    "",
    "Cells release energy from glucose.",
  ].join("\n");

  it("splits by H2 with null cloNum, index labels, titles preserved", () => {
    expect(detectSplitLevel(md)).toBe(2);

    const file = buildFile({ name: "Bio note", md });
    expect(file.sections.length).toBe(2);

    const [a, b] = file.sections;
    expect(a!.cloNum).toBeNull();
    expect(a!.label).toBe("§1");
    expect(a!.title).toBe("Photosynthesis");

    expect(b!.cloNum).toBeNull();
    expect(b!.label).toBe("§2");
    expect(b!.title).toBe("Respiration");
  });
});

// ---------------------------------------------------------------
// Unicode / emoji headings + bodies → no crash, titles preserved.
// ---------------------------------------------------------------
describe("buildFile — unicode / emoji content", () => {
  const md = [
    "## CLO 1: Neürotransmïtters 🧠",
    "",
    "Sérotonin (5-HT) raises mood 😀 — and αβγ Greek letters survive.",
    "",
    "## CLO 2: 記憶 (memory) 🧪",
    "",
    "海馬 hippocampus consolidates memories. Émojis: 🔬🧬.",
  ].join("\n");

  it("does not crash and preserves unicode titles/bodies", () => {
    expect(() => buildFile({ name: "Unicode note", md })).not.toThrow();
    const file = buildFile({ name: "Unicode note", md });
    expect(file.sections.length).toBe(2);

    const [a, b] = file.sections;
    expect(a!.title).toBe("Neürotransmïtters 🧠");
    expect(a!.md).toContain("😀");
    expect(b!.title).toBe("記憶 (memory) 🧪");
    expect(b!.md).toContain("海馬");

    // Retrieve must also survive unicode tokens.
    expect(() => retrieve("hippocampus memory 記憶", [file])).not.toThrow();
  });
});

// ---------------------------------------------------------------
// Forced level override vs auto-detect.
// ---------------------------------------------------------------
describe("buildFile — forced split-level override", () => {
  const md = [
    "# Banner One",
    "",
    "Body under banner one.",
    "",
    "## CLO 1: Sub A",
    "",
    "Sub A body.",
    "",
    "# Banner Two",
    "",
    "Body under banner two.",
    "",
    "## CLO 2: Sub B",
    "",
    "Sub B body.",
  ].join("\n");

  it("auto-detect picks the CLO level (H2)", () => {
    expect(detectSplitLevel(md)).toBe(2);
    const auto = buildFile({ name: "Override note", md });
    expect(auto.splitLevel).toBe(2);
    expect(auto.sections.length).toBe(2); // two CLOs
  });

  it("level:1 override is respected (splits at the H1 banners instead)", () => {
    const forced = buildFile({ name: "Override note", md, level: 1 });
    expect(forced.splitLevel).toBe(1);
    expect(forced.sections.length).toBe(2); // two H1 banners
    expect(forced.sections[0]!.title).toBe("Banner One");
    expect(forced.sections[1]!.title).toBe("Banner Two");
    // The H2 CLOs are nested inside the H1 section bodies.
    expect(forced.sections[0]!.md).toContain("## CLO 1: Sub A");
  });
});

// ---------------------------------------------------------------
// Empty / whitespace-only content → 1 section, no throw.
// ---------------------------------------------------------------
describe("buildFile — empty / whitespace-only content", () => {
  it("empty string → 1 section, empty-ish body, no throw", () => {
    let file!: ReturnType<typeof buildFile>;
    expect(() => {
      file = buildFile({ name: "Empty note", md: "" });
    }).not.toThrow();
    expect(file.splitLevel).toBeNull();
    expect(file.sections.length).toBe(1);
    expect(file.sections[0]!.md).toBe("");
  });

  it("whitespace-only string → 1 section, trimmed empty body, no throw", () => {
    const file = buildFile({ name: "WS note", md: "   \n\n\t  \n  " });
    expect(file.splitLevel).toBeNull();
    expect(file.sections.length).toBe(1);
    expect(file.sections[0]!.md).toBe("");
  });
});

// ---------------------------------------------------------------
// previewSplit consistency with buildFile.
// ---------------------------------------------------------------
describe("previewSplit — consistency with buildFile", () => {
  const md = [
    "# Banner",
    "",
    "intro",
    "",
    "## CLO 1: Alpha",
    "",
    "alpha body",
    "",
    "### nested",
    "",
    "nested body",
    "",
    "## CLO 2: Beta",
    "",
    "beta body",
  ].join("\n");

  it("returns levelsPresent, detectedLevel, and a sectionCount matching buildFile", () => {
    const preview = previewSplit(md);
    expect(preview.levelsPresent).toEqual(headingLevelsPresent(md));
    expect(preview.levelsPresent).toEqual([1, 2, 3]);
    expect(preview.detectedLevel).toBe(2);
    // Default auto-detect → single level (H2).
    expect(preview.selectedLevels).toEqual([2]);

    const file = buildFile({ name: "Preview note", md });
    expect(preview.detectedLevel).toBe(file.splitLevel);
    expect(preview.sectionCount).toBe(file.sections.length);

    // The preview tree must line up with the built nav (cloNum + title).
    expect(preview.tree.length).toBe(file.nav.length);
    preview.tree.forEach((p, i) => {
      const n = file.nav[i]!;
      expect(p.cloNum).toBe(n.cloNum);
      expect(p.title).toBe(n.title);
    });
  });

  it("honours override levels just like buildFile", () => {
    const preview = previewSplit(md, [1]);
    expect(preview.selectedLevels).toEqual([1]);
    const file = buildFile({ name: "Preview note", md, levels: [1] });
    expect(preview.sectionCount).toBe(file.sections.length);
    expect(preview.tree.length).toBe(file.nav.length);
  });

  it("reports null detectedLevel for a headingless document", () => {
    const flat = "just a wall of text with no headings whatsoever.";
    const preview = previewSplit(flat);
    expect(preview.levelsPresent).toEqual([]);
    expect(preview.detectedLevel).toBeNull();
    expect(preview.selectedLevels).toEqual([]);
    // No headings at the chosen levels → buildFile wraps the whole file as one
    // section, so the preview reports a single whole-file section.
    expect(preview.sectionCount).toBe(1);
    expect(splitByLevel(flat, null).sections.length).toBe(0);
  });
});

// ---------------------------------------------------------------
// Retrieve robustness: adversarial queries never throw, always array <= topK.
// ---------------------------------------------------------------
describe("retrieve — adversarial query robustness", () => {
  const md = [
    "## CLO 1: Serotonin",
    "",
    "Serotonin modulates mood and arousal in the brain.",
    "",
    "## CLO 2: Hippocampus",
    "",
    "The hippocampus consolidates declarative memory.",
  ].join("\n");
  const file = buildFile({ name: "Robust note", week: 8, md });
  const files = [file];

  const adversarial: Array<[string, string]> = [
    ["empty query", ""],
    ["whitespace query", "   \n\t  "],
    ["only stopwords", "the and of to in on with what how"],
    ["punctuation only", "?!.,;:—–()[]{}<>"],
    ["markdown noise", "## **_`[x](http://y)`_** ---- |a|b|"],
    ["mixed unicode", "🧠 記憶 αβγ ?!"],
  ];

  for (const [name, query] of adversarial) {
    it(`never throws and returns an array <= topK for: ${name}`, () => {
      let results!: ReturnType<typeof retrieve>;
      expect(() => {
        results = retrieve(query, files, { topK: 6 });
      }).not.toThrow();
      expect(Array.isArray(results)).toBe(true);
      expect(results.length).toBeLessThanOrEqual(6);
    });
  }

  it("respects an explicit smaller topK on adversarial input", () => {
    const results = retrieve("the of and what", files, { topK: 1 });
    expect(results.length).toBeLessThanOrEqual(1);
  });
});
