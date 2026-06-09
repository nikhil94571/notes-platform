/* ============================================================
   TESTS — hybrid (lexical + vector) retrieval with RRF fusion.
   Network-free: uses MockEmbeddingProvider. Covers:
     - ≤ topK, dedupe by sectionId,
     - a vector-ranked section surfacing in the fused result even when
       lexical ranks it low (the FUSION mechanic, not vector magic),
     - lexical-only fallback when the store is empty (never throws).
   ============================================================ */

import { describe, it, expect } from "vitest";
import type { Section, VaultFile } from "../src/types.js";
import { MockEmbeddingProvider } from "../src/retrieve/embeddings.js";
import { VectorStore } from "../src/retrieve/vector-store.js";
import { embedVault } from "../src/retrieve/vectorize.js";
import { hybridRetrieve } from "../src/retrieve/hybrid.js";

function section(id: string, fileId: string, title: string, md: string): Section {
  return { id, fileId, cloNum: null, label: id, title, level: 2, md };
}
function file(id: string, name: string, sections: Section[]): VaultFile {
  return { id, name, week: null, splitLevels: [2], splitLevel: null, preMd: "", sections, nav: [] };
}

const hippocampus = section(
  "s_hipp", "f1", "Hippocampus and memory",
  "The hippocampus consolidates new declarative memories; bilateral damage " +
    "prevents the formation of new long-term memories (anterograde amnesia).",
);
const serotonin = section(
  "s_sero", "f1", "Serotonin and mood",
  "Low synaptic serotonin is linked to depressed mood; SSRIs raise serotonin.",
);
const retina = section(
  "s_ret", "f2", "Retina and rods",
  "Rods in the retina are photoreceptors specialised for dim peripheral vision.",
);
const files = [file("f1", "Neuro", [hippocampus, serotonin]), file("f2", "Vision", [retina])];

async function freshStore(): Promise<{ store: VectorStore; provider: MockEmbeddingProvider }> {
  const provider = new MockEmbeddingProvider();
  const store = new VectorStore();
  await embedVault(files, provider, store);
  return { store, provider };
}

describe("hybridRetrieve", () => {
  it("returns at most topK results and dedupes by sectionId", async () => {
    const { store, provider } = await freshStore();
    const out = await hybridRetrieve("memory and mood in the brain", files, {
      topK: 2,
      store,
      embeddingProvider: provider,
    });
    expect(out.length).toBeLessThanOrEqual(2);
    const ids = out.map((r) => r.section.id);
    expect(new Set(ids).size).toBe(ids.length); // no dupes
  });

  it("surfaces a vector-ranked hit that lexical ranks low (fusion mechanic)", async () => {
    // Query shares strong vocabulary with serotonin/retina but NOT the precise
    // amnesia phrasing. We make the vector store rank the hippocampus section
    // top for the query, while lexical ranks it low/absent. RRF must still pull
    // it into the fused top results because it leads the vector list.
    const provider = new MockEmbeddingProvider();
    const store = new VectorStore();

    // Hand-craft vectors so the query is closest to the hippocampus section,
    // independent of lexical overlap. (Vectors are unit-normalized already.)
    store.upsert([
      { sectionId: "s_hipp", fileId: "f1", contentHash: "h1", vector: [1, 0, 0] },
      { sectionId: "s_sero", fileId: "f1", contentHash: "h2", vector: [0, 1, 0] },
      { sectionId: "s_ret", fileId: "f2", contentHash: "h3", vector: [0, 0, 1] },
    ]);
    // A query embedder that always points at the hippocampus axis, so the
    // vector list ranks s_hipp #1 regardless of the (lexical) query string.
    const vectorTopProvider = {
      name: "fixed",
      dims: 3,
      embed: async (_texts: string[]) => [[0.96, 0.2, 0.2]],
    };

    // The query text overlaps serotonin/retina lexically, NOT hippocampus.
    const query = "rods retina photoreceptor serotonin mood ssris";
    const out = await hybridRetrieve(query, files, {
      topK: 3,
      store,
      embeddingProvider: vectorTopProvider,
    });
    const ids = out.map((r) => r.section.id);
    // The hippocampus section — which lexical alone would rank below the two
    // vocabulary-matching sections — is pulled in by the vector list via RRF.
    expect(ids).toContain("s_hipp");
    void provider;
  });

  it("falls back to lexical-only when the store is empty (never throws)", async () => {
    const provider = new MockEmbeddingProvider();
    const emptyStore = new VectorStore(); // size 0
    const out = await hybridRetrieve("which brain region forms memories", files, {
      topK: 3,
      store: emptyStore,
      embeddingProvider: provider,
    });
    expect(out.length).toBeGreaterThan(0);
    // Lexical ranks the hippocampus/memory section first.
    expect(out[0]!.section.id).toBe("s_hipp");
  });

  it("does not throw when the embedder fails — degrades to lexical", async () => {
    const store = new VectorStore();
    // Non-empty store so the vector path is attempted...
    store.upsert([{ sectionId: "s_hipp", fileId: "f1", contentHash: "h1", vector: [1, 0, 0] }]);
    const throwingProvider = {
      name: "boom",
      dims: 3,
      embed: async (_texts: string[]): Promise<number[][]> => {
        throw new Error("embedding service down");
      },
    };
    const out = await hybridRetrieve("memory formation in the brain", files, {
      topK: 3,
      store,
      embeddingProvider: throwingProvider,
    });
    // Lexical still works.
    expect(out.length).toBeGreaterThan(0);
    expect(out[0]!.section.id).toBe("s_hipp");
  });

  it("lexicalWeight tilts fusion toward the lexical ranking", async () => {
    const { store, provider } = await freshStore();
    const out = await hybridRetrieve("hippocampus declarative memory consolidation", files, {
      topK: 3,
      store,
      embeddingProvider: provider,
      lexicalWeight: 5,
    });
    expect(out[0]!.section.id).toBe("s_hipp");
  });
});
