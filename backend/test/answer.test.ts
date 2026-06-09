/* ============================================================
   ANSWER ENGINE TESTS — MockProvider only (no network).
   Verifies citation offsets are exact, sources counted, mode
   echoed, and notesOnly never adds ungrounded sentences.
   ============================================================ */

import { describe, expect, it } from "vitest";

import { createAnswerProvider } from "../src/answer/engine.js";
import { MockProvider } from "../src/answer/mock.js";
import type { AnswerRequest, RetrievedSection, Section, VaultFile } from "../src/types.js";

function makeRetrieved(): RetrievedSection[] {
  const fileA: VaultFile = {
    id: "file-a",
    name: "Week 8 — Neuro.md",
    week: 8,
    splitLevels: [2],
    splitLevel: 2,
    preMd: "",
    sections: [],
    nav: [],
  };
  const secA: Section = {
    id: "sec-a",
    fileId: "file-a",
    cloNum: 4,
    label: "C4",
    title: "Serotonin",
    level: 2,
    md: "Serotonin modulates mood and arousal. It is synthesised from tryptophan.",
  };
  fileA.sections = [secA];

  const fileB: VaultFile = {
    id: "file-b",
    name: "Misc.md",
    week: null,
    splitLevels: [2],
    splitLevel: null,
    preMd: "",
    sections: [],
    nav: [],
  };
  const secB: Section = {
    id: "sec-b",
    fileId: "file-b",
    cloNum: null,
    label: "C12",
    title: "Hippocampus",
    level: 2,
    md: "The hippocampus is critical for forming new declarative memories. Damage causes anterograde amnesia.",
  };
  fileB.sections = [secB];

  return [
    { section: secA, file: fileA, score: 0.9 },
    { section: secB, file: fileB, score: 0.7 },
  ];
}

describe("MockProvider", () => {
  const retrieved = makeRetrieved();
  const sectionById = new Map(retrieved.map((r) => [r.section.id, r.section]));

  it("produces non-empty sentences with exact citation offsets", async () => {
    const provider = new MockProvider();
    const req: AnswerRequest = { question: "What does serotonin do?", retrieved, mode: "full" };
    const result = await provider.answer(req);

    expect(result.sentences.length).toBeGreaterThan(0);

    for (const sentence of result.sentences) {
      expect(sentence.text.length).toBeGreaterThan(0);
      expect(sentence.citations.length).toBeGreaterThan(0);
      for (const c of sentence.citations) {
        const section = sectionById.get(c.sectionId);
        expect(section).toBeDefined();
        // Offsets must be exact: citedText === md.slice(startChar, endChar).
        expect(c.citedText).toBe(section!.md.slice(c.startChar, c.endChar));
        expect(c.endChar).toBeGreaterThan(c.startChar);
      }
    }
  });

  it("counts distinct cited sources and echoes mode + retrieved", async () => {
    const provider = new MockProvider();
    const result = await provider.answer({
      question: "q",
      retrieved,
      mode: "full",
    });

    const distinct = new Set(
      result.sentences.flatMap((s) => s.citations.map((c) => c.sectionId)),
    );
    expect(result.sources).toBe(distinct.size);
    expect(result.sources).toBe(2); // both fabricated sections get cited
    expect(result.mode).toBe("full");
    expect(result.confidence).toBe("high");
    expect(result.retrieved).toEqual([
      { label: "W8·C4", title: "Serotonin" },
      { label: "C12", title: "Hippocampus" }, // no week+clo → falls back to label
    ]);
    expect(result.usage).toBeUndefined();
  });

  it("notesOnly mode adds no ungrounded sentences", async () => {
    const provider = new MockProvider();
    const result = await provider.answer({
      question: "q",
      retrieved,
      mode: "notesOnly",
    });

    expect(result.mode).toBe("notesOnly");
    for (const sentence of result.sentences) {
      expect(sentence.ungrounded).toBeUndefined();
      expect(sentence.citations.length).toBeGreaterThan(0);
    }
  });
});

describe("createAnswerProvider", () => {
  it("returns the mock provider when requested", () => {
    const provider = createAnswerProvider({ provider: "mock", model: "claude-opus-4-8" });
    expect(provider.name).toBe("mock");
  });

  it("throws when anthropic is requested without an API key", () => {
    expect(() =>
      createAnswerProvider({ provider: "anthropic", model: "claude-opus-4-8" }),
    ).toThrow(/api key/i);
  });

  it("returns the anthropic provider when given a key", () => {
    const provider = createAnswerProvider({
      provider: "anthropic",
      apiKey: "sk-test",
      model: "claude-opus-4-8",
    });
    expect(provider.name).toBe("anthropic");
  });
});
