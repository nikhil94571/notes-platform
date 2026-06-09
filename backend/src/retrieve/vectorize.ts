/* ============================================================
   VECTORIZE — embed a vault's sections into a VectorStore, skipping
   any section whose content hasn't changed since it was last embedded.
   This is the bridge between the ingest corpus (file.sections) and the
   vector layer: same units, content-hash caching, batched embedding.
   ============================================================ */

import { createHash } from "node:crypto";
import type { Section, VaultFile } from "../types.js";
import type { EmbeddingProvider } from "./embeddings.js";
import type { VectorEntry, VectorStore } from "./vector-store.js";

/** Content hash for a section: title + body. If either changes, the section
 *  is re-embedded; otherwise the cached vector is reused. */
export function sectionContentHash(section: Section): string {
  return createHash("sha256").update(`${section.title}\n${section.md}`).digest("hex");
}

/** The text we actually embed for a section: title then body, so the heading's
 *  topic signal is part of the vector (parallels the lexical title up-weight). */
function sectionEmbedText(section: Section): string {
  return `${section.title}\n${section.md}`;
}

/** How many sections to embed per provider call. The OpenAI provider further
 *  sub-batches internally; this bounds how much we hold in flight at once. */
const EMBED_BATCH = 100;

export interface EmbedVaultResult {
  /** Sections freshly embedded this run. */
  embedded: number;
  /** Sections skipped because their content hash already matched. */
  cached: number;
}

/**
 * Embed every section across `files` into `store`, embedding only those whose
 * content hash isn't already present, then persist once.
 *
 * Returns counts of freshly-embedded vs. cache-hit sections.
 */
export async function embedVault(
  files: VaultFile[],
  provider: EmbeddingProvider,
  store: VectorStore,
): Promise<EmbedVaultResult> {
  // Collect the sections that need (re)embedding.
  const pending: Array<{ section: Section; hash: string }> = [];
  let cached = 0;

  for (const file of files) {
    for (const section of file.sections) {
      const hash = sectionContentHash(section);
      if (store.has(section.id, hash)) {
        cached++;
      } else {
        pending.push({ section, hash });
      }
    }
  }

  // Embed the pending sections in batches and upsert.
  let embedded = 0;
  for (let start = 0; start < pending.length; start += EMBED_BATCH) {
    const batch = pending.slice(start, start + EMBED_BATCH);
    const vectors = await provider.embed(batch.map((p) => sectionEmbedText(p.section)));
    const upserts: VectorEntry[] = batch.map((p, i) => ({
      sectionId: p.section.id,
      fileId: p.section.fileId,
      contentHash: p.hash,
      vector: vectors[i]!,
    }));
    store.upsert(upserts);
    embedded += upserts.length;
  }

  if (embedded > 0) store.save(provider.dims);
  return { embedded, cached };
}
