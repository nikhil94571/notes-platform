/* ============================================================
   TESTS — embeddings + vector store + embedVault caching.
   Uses the network-free MockEmbeddingProvider exclusively, so these
   run offline with no API key. Covers cosine ranking, content-hash
   caching, and JSON persistence round-trip.
   ============================================================ */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Section, VaultFile } from "../src/types.js";
import { MockEmbeddingProvider, createEmbeddingProvider } from "../src/retrieve/embeddings.js";
import { VectorStore } from "../src/retrieve/vector-store.js";
import { embedVault, sectionContentHash } from "../src/retrieve/vectorize.js";

function section(id: string, fileId: string, title: string, md: string): Section {
  return { id, fileId, cloNum: null, label: id, title, level: 2, md };
}
function file(id: string, name: string, sections: Section[]): VaultFile {
  return { id, name, week: null, splitLevels: [2], splitLevel: null, preMd: "", sections, nav: [] };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vec-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("MockEmbeddingProvider", () => {
  it("is deterministic: identical text → identical vector", async () => {
    const p = new MockEmbeddingProvider();
    const [a] = await p.embed(["the hippocampus stores memories"]);
    const [b] = await p.embed(["the hippocampus stores memories"]);
    expect(a).toEqual(b);
    expect(a!.length).toBe(p.dims);
  });

  it("produces unit-normalized vectors", async () => {
    const p = new MockEmbeddingProvider();
    const [v] = await p.embed(["serotonin and dopamine in the synapse"]);
    const norm = Math.sqrt(v!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 6);
  });

  it("scores shared-token texts closer than disjoint ones (cosine)", async () => {
    const p = new MockEmbeddingProvider();
    const [q, shared, disjoint] = await p.embed([
      "hippocampus memory formation",
      "the hippocampus forms new memory",
      "rods cones retina photoreceptor light",
    ]);
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    expect(dot(q!, shared!)).toBeGreaterThan(dot(q!, disjoint!));
  });

  it("createEmbeddingProvider('mock') needs no key", () => {
    const p = createEmbeddingProvider({ provider: "mock", model: "irrelevant" });
    expect(p.name).toBe("mock");
  });
});

describe("VectorStore", () => {
  it("ranks by cosine (dot of normalized vectors), respecting topK", async () => {
    const p = new MockEmbeddingProvider();
    const texts = ["hippocampus and memory", "serotonin and mood", "retina and rods"];
    const vectors = await p.embed(texts);
    const storeV = new VectorStore();
    storeV.upsert(
      vectors.map((vector, i) => ({ sectionId: `s${i}`, fileId: "f", contentHash: `h${i}`, vector })),
    );
    const [query] = await p.embed(["which region stores memory hippocampus"]);
    const hits = storeV.search(query!, 2);
    expect(hits.length).toBe(2);
    expect(hits[0]!.sectionId).toBe("s0"); // memory/hippocampus closest
    // scores sorted descending
    expect(hits[0]!.score).toBeGreaterThanOrEqual(hits[1]!.score);
  });

  it("has() tracks content hash; search returns nothing when empty", () => {
    const storeV = new VectorStore();
    expect(storeV.size).toBe(0);
    expect(storeV.search([1, 0, 0], 5)).toEqual([]);
    storeV.upsert([{ sectionId: "s1", fileId: "f", contentHash: "abc", vector: [1, 0] }]);
    expect(storeV.has("s1", "abc")).toBe(true);
    expect(storeV.has("s1", "different")).toBe(false);
    expect(storeV.has("missing", "abc")).toBe(false);
  });

  it("persists and reloads (round-trip)", async () => {
    const path = join(dir, "embeddings.json");
    const p = new MockEmbeddingProvider();
    const [v] = await p.embed(["persist me"]);
    const a = new VectorStore(path);
    a.upsert([{ sectionId: "s1", fileId: "f", contentHash: "h1", vector: v! }]);
    a.save(p.dims);
    expect(existsSync(path)).toBe(true);

    const b = new VectorStore(path);
    expect(b.size).toBe(1);
    expect(b.has("s1", "h1")).toBe(true);
    expect(b.entries()[0]!.vector).toEqual(v);
  });
});

describe("embedVault content-hash caching", () => {
  const files = [
    file("f1", "Neuro", [
      section("s1", "f1", "Hippocampus", "The hippocampus consolidates declarative memory."),
      section("s2", "f1", "Serotonin", "Low serotonin is linked to depressed mood."),
    ]),
  ];

  it("embeds all sections on first run, all cached on second", async () => {
    const p = new MockEmbeddingProvider();
    const storeV = new VectorStore(join(dir, "embeddings.json"));

    const first = await embedVault(files, p, storeV);
    expect(first).toEqual({ embedded: 2, cached: 0 });
    expect(storeV.size).toBe(2);

    const second = await embedVault(files, p, storeV);
    expect(second).toEqual({ embedded: 0, cached: 2 });
  });

  it("re-embeds only the section whose md changed", async () => {
    const p = new MockEmbeddingProvider();
    const storeV = new VectorStore(join(dir, "embeddings.json"));
    await embedVault(files, p, storeV);

    // Mutate one section's body → its content hash changes.
    const edited = [
      file("f1", "Neuro", [
        section("s1", "f1", "Hippocampus", "The hippocampus consolidates declarative memory."),
        section("s2", "f1", "Serotonin", "Serotonin levels modulate mood AND sleep architecture."),
      ]),
    ];
    const res = await embedVault(edited, p, storeV);
    expect(res).toEqual({ embedded: 1, cached: 1 });
  });

  it("content hash is stable for identical content and changes with edits", () => {
    const s = section("x", "f", "Title", "body text");
    const same = section("x", "f", "Title", "body text");
    const diff = section("x", "f", "Title", "body text edited");
    expect(sectionContentHash(s)).toBe(sectionContentHash(same));
    expect(sectionContentHash(s)).not.toBe(sectionContentHash(diff));
  });
});
