/* ============================================================
   TESTS — lexical retriever behaviour.
   Fabricated single-topic sections let us assert ranking,
   topK limiting, the no-overlap fallback, and the file
   back-reference, with zero external dependencies.
   ============================================================ */

import { describe, it, expect } from "vitest";
import type { Section, VaultFile } from "../src/types.js";
import { retrieve } from "../src/retrieve/retriever.js";
import { tokenize } from "../src/retrieve/lexical.js";

function section(id: string, fileId: string, title: string, md: string): Section {
  return { id, fileId, cloNum: null, label: id, title, level: 2, md };
}

function file(id: string, name: string, sections: Section[]): VaultFile {
  return { id, name, week: null, splitLevels: [2], splitLevel: null, preMd: "", sections, nav: [] };
}

// Three distinct, single-topic sections spread across two files.
const serotonin = section(
  "s1", "f1", "Serotonin and depression",
  "Low serotonin levels in the brain are linked to depressed mood. SSRIs raise " +
    "synaptic serotonin and lift mood over several weeks, easing depression.",
);
const hippocampus = section(
  "s2", "f1", "Hippocampus and memory",
  "The hippocampus consolidates new declarative memories. Damage to the " +
    "hippocampus impairs the formation of long-term memory.",
);
const retina = section(
  "s3", "f2", "Retina and rods",
  "Rods in the retina are photoreceptors specialised for dim light and " +
    "peripheral vision, while cones handle colour in bright light.",
);

const files: VaultFile[] = [
  file("f1", "Neuro notes", [serotonin, hippocampus]),
  file("f2", "Vision notes", [retina]),
];

describe("retrieve", () => {
  it("ranks the serotonin/depression section first for a mood query", () => {
    const results = retrieve("how does serotonin affect mood", files);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.section.id).toBe("s1");
    expect(results[0]!.score).toBeGreaterThan(0);
  });

  it("ranks the memory section first for a memory query", () => {
    const results = retrieve("which brain region forms memories", files);
    expect(results[0]!.section.id).toBe("s2");
  });

  it("respects topK", () => {
    const results = retrieve("brain memory mood serotonin retina rods light", files, { topK: 2 });
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it("excludes zero-score sections from a focused query", () => {
    // "rods" only overlaps the retina section.
    const results = retrieve("rods photoreceptors dim light", files);
    expect(results.every((r) => r.score > 0)).toBe(true);
    expect(results[0]!.section.id).toBe("s3");
  });

  it("falls back to non-empty results when there is no lexical overlap", () => {
    const results = retrieve("quantum chromodynamics gluon lagrangian", files, { topK: 3 });
    expect(results.length).toBeGreaterThan(0);
    // Fallback rows are marked score 0 to signal "no real match".
    expect(results.every((r) => r.score === 0)).toBe(true);
  });

  it("attaches the correct file back-reference", () => {
    const results = retrieve("rods retina dim light", files);
    const top = results[0]!;
    expect(top.section.id).toBe("s3");
    expect(top.file.id).toBe("f2");
    expect(top.file.name).toBe("Vision notes");
  });

  it("returns empty for an empty vault and for topK 0", () => {
    expect(retrieve("anything", [])).toEqual([]);
    expect(retrieve("serotonin", files, { topK: 0 })).toEqual([]);
  });
});

describe("tokenize", () => {
  it("lowercases, drops stopwords/short tokens, and light-stems", () => {
    const toks = tokenize("The neurons are firing rapidly!");
    expect(toks).not.toContain("the");   // stopword
    expect(toks).not.toContain("are");   // stopword
    expect(toks).toContain("neuron");    // "neurons" -> "neuron"
  });

  it("strips markdown punctuation", () => {
    const toks = tokenize("## **Serotonin** affects _mood_ [link](http://x)");
    expect(toks).toContain("serotonin");
    expect(toks).toContain("mood");
    expect(toks).toContain("link"); // link label kept, url dropped
    expect(toks).not.toContain("http");
  });
});
