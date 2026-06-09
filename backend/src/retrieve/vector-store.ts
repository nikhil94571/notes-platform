/* ============================================================
   VECTOR STORE — an in-memory matrix of section embeddings with
   JSON persistence. At ~165–1000 chunks a plain array + linear
   cosine scan is plenty fast; no external vector DB (design §3).
   Vectors are pre-normalized by the embedding provider, so cosine
   similarity reduces to a dot product.
   ============================================================ */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** One embedded section. `contentHash` lets us skip re-embedding a section
 *  whose `md` (and title) are unchanged across runs. */
export interface VectorEntry {
  sectionId: string;
  fileId: string;
  /** Hash of the content that produced `vector` (title + md). */
  contentHash: string;
  /** Unit-normalized embedding. */
  vector: number[];
}

/** A single cosine-ranked hit. */
export interface VectorHit {
  sectionId: string;
  score: number;
}

/** On-disk shape. Versioned so a future dims/model change can invalidate. */
interface PersistShape {
  version: 1;
  dims: number | null;
  entries: VectorEntry[];
}

function dot(a: number[], b: number[]): number {
  // Tolerate length mismatches defensively (e.g. a stale persisted vector of a
  // different dimensionality); score only over the shared prefix.
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export class VectorStore {
  /** sectionId -> entry. One vector per section (latest content wins). */
  private byId = new Map<string, VectorEntry>();

  constructor(private readonly persistPath?: string) {
    if (persistPath && existsSync(persistPath)) {
      try {
        const raw = JSON.parse(readFileSync(persistPath, "utf8")) as PersistShape;
        for (const e of raw.entries ?? []) this.byId.set(e.sectionId, e);
      } catch {
        // Corrupt/old file — start empty rather than crash.
        this.byId.clear();
      }
    }
  }

  /** Number of stored vectors. */
  get size(): number {
    return this.byId.size;
  }

  /** Insert or replace entries (keyed by sectionId). Does NOT persist —
   *  call `save()` (or use `vectorize.embedVault`, which persists once). */
  upsert(entries: VectorEntry[]): void {
    for (const e of entries) this.byId.set(e.sectionId, e);
  }

  /** True iff this section is already embedded with this exact contentHash. */
  has(sectionId: string, contentHash: string): boolean {
    const e = this.byId.get(sectionId);
    return !!e && e.contentHash === contentHash;
  }

  /** Drop a section's vector (e.g. when its file is removed). */
  delete(sectionId: string): void {
    this.byId.delete(sectionId);
  }

  /** Top-K sections by cosine similarity to `queryVec`. Since stored vectors
   *  and queries are unit-normalized, cosine == dot product. Returns up to
   *  `topK` hits sorted by descending score. */
  search(queryVec: number[], topK: number): VectorHit[] {
    if (topK <= 0 || this.byId.size === 0) return [];
    const hits: VectorHit[] = [];
    for (const e of this.byId.values()) {
      hits.push({ sectionId: e.sectionId, score: dot(queryVec, e.vector) });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, topK);
  }

  /** All stored entries (e.g. for inspection/tests). */
  entries(): VectorEntry[] {
    return [...this.byId.values()];
  }

  /** Persist to the configured path (or an explicit override). No-op when no
   *  path is set. */
  save(dims: number | null = null, path = this.persistPath): void {
    if (!path) return;
    const shape: PersistShape = { version: 1, dims, entries: this.entries() };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(shape), "utf8");
  }
}
