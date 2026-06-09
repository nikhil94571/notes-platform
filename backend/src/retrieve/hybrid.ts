/* ============================================================
   HYBRID RETRIEVE — fuse lexical BM25 with vector recall.
   Lexical (retriever.ts) nails shared-vocabulary queries; vectors add
   recall for PARAPHRASED queries that don't share tokens with the note
   (design §2 "un-anticipated phrasing"). We blend the two RANKINGS with
   Reciprocal Rank Fusion (RRF).

   Why RRF over a weighted score blend: lexical BM25 scores and cosine
   similarities live on completely different, unbounded/■-bounded scales,
   so normalizing them to compare is fiddly and brittle. RRF ignores the
   raw scores and fuses *ranks*, which is scale-free, robust, and the
   standard choice for combining heterogeneous retrievers. We expose a
   `lexicalWeight` knob that tilts the fusion toward lexical when desired.

   Safety: if the store is empty, or embedding the query fails, we fall
   back to lexical-only and NEVER throw — vector search is a pure recall
   augment, not a dependency.
   ============================================================ */

import type { RetrievedSection, Section, VaultFile } from "../types.js";
import { retrieve } from "./retriever.js";
import type { EmbeddingProvider } from "./embeddings.js";
import type { VectorStore } from "./vector-store.js";

export interface HybridOpts {
  topK: number;
  store: VectorStore;
  embeddingProvider: EmbeddingProvider;
  /** Relative weight of the lexical list in the fusion (default 1 = equal).
   *  >1 favours lexical, <1 favours vector. Applied as a per-list multiplier
   *  on the RRF contribution. */
  lexicalWeight?: number;
}

/** RRF smoothing constant. The standard k≈60 keeps any single list from
 *  dominating: rank 1 contributes 1/61, rank 10 contributes 1/70, etc. */
const RRF_K = 60;

/** Pull a generously-sized candidate pool from each retriever before fusing,
 *  so a section ranked modestly by one list but highly by the other can still
 *  surface in the top-K. */
const CANDIDATE_MULTIPLIER = 4;
const MIN_CANDIDATES = 20;

/** Build a sectionId -> {section, file} resolver over the in-scope files. */
function buildResolver(files: VaultFile[]): Map<string, { section: Section; file: VaultFile }> {
  const map = new Map<string, { section: Section; file: VaultFile }>();
  for (const file of files) {
    for (const section of file.sections) map.set(section.id, { section, file });
  }
  return map;
}

/** Add each ranked sectionId's RRF contribution into `acc`. */
function accumulateRrf(
  ranked: string[],
  weight: number,
  acc: Map<string, number>,
): void {
  for (let rank = 0; rank < ranked.length; rank++) {
    const id = ranked[rank]!;
    const contribution = weight * (1 / (RRF_K + rank + 1));
    acc.set(id, (acc.get(id) ?? 0) + contribution);
  }
}

/**
 * Hybrid retrieval: fuse lexical BM25 and vector cosine rankings with RRF.
 *
 * - Gets a lexical ranking via the existing `retrieve()`.
 * - Gets a vector ranking via `embeddingProvider.embed([query])` →
 *   `store.search()`.
 * - Fuses the two by Reciprocal Rank Fusion, dedupes by sectionId, and
 *   returns the top-`topK` as RetrievedSection[] (score = fused RRF score).
 *
 * Falls back to lexical-only (and never throws) when the store is empty or
 * the embedding call fails.
 */
export async function hybridRetrieve(
  query: string,
  files: VaultFile[],
  opts: HybridOpts,
): Promise<RetrievedSection[]> {
  const { topK, store, embeddingProvider } = opts;
  const lexicalWeight = opts.lexicalWeight ?? 1;
  const vectorWeight = 1;
  if (topK <= 0 || files.length === 0) return [];

  const resolver = buildResolver(files);
  const poolSize = Math.max(MIN_CANDIDATES, topK * CANDIDATE_MULTIPLIER);

  // --- Lexical ranking (always available, pure, never throws). ---
  const lexical = retrieve(query, files, { topK: poolSize });
  const lexicalIds = lexical.map((r) => r.section.id);

  // --- Vector ranking (best-effort; falls back to lexical-only on any issue). ---
  let vectorIds: string[] = [];
  if (store.size > 0) {
    try {
      const [queryVec] = await embeddingProvider.embed([query]);
      if (queryVec && queryVec.length > 0) {
        vectorIds = store
          .search(queryVec, poolSize)
          // Keep only hits we can resolve to in-scope sections (the store may
          // hold vectors for files outside this query's file filter).
          .filter((h) => resolver.has(h.sectionId))
          .map((h) => h.sectionId);
      }
    } catch (err) {
      // Recall augment failed — degrade gracefully to lexical-only.
      console.warn(
        `hybridRetrieve: vector search failed, using lexical-only: ${err instanceof Error ? err.message : String(err)}`,
      );
      vectorIds = [];
    }
  }

  // No vector signal at all → behave exactly like the lexical retriever.
  if (vectorIds.length === 0) {
    return lexical.slice(0, topK);
  }

  // --- Fuse with RRF. ---
  const fused = new Map<string, number>();
  accumulateRrf(lexicalIds, lexicalWeight, fused);
  accumulateRrf(vectorIds, vectorWeight, fused);

  const ranked = [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK);

  const out: RetrievedSection[] = [];
  for (const [sectionId, score] of ranked) {
    const hit = resolver.get(sectionId);
    if (hit) out.push({ section: hit.section, file: hit.file, score });
  }
  return out;
}
