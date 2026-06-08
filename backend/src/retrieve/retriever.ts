/* ============================================================
   RETRIEVER — lexical top-K section retrieval over a vault.
   Flattens every section across all files into a BM25 corpus and
   returns the most query-relevant sections as RetrievedSection[].
   Pure function, no I/O, no external services.
   ============================================================ */

import type { Section, VaultFile, RetrievedSection } from "../types.js";
import { tokenize, buildCorpus, bm25Score, DEFAULT_BM25 } from "./lexical.js";

/** How many times to repeat title tokens so titles outweigh body text.
 *  A section's heading is a strong topic signal, so we count it ~3x. */
const TITLE_WEIGHT = 3;

const DEFAULT_TOP_K = 6;

/** Build the scoring text for a section: title tokens (repeated to
 *  up-weight the heading) followed by the markdown body tokens. */
function sectionTokens(section: Section): string[] {
  const titleToks = tokenize(section.title);
  const bodyToks = tokenize(section.md);
  const tokens: string[] = [];
  for (let i = 0; i < TITLE_WEIGHT; i++) tokens.push(...titleToks);
  tokens.push(...bodyToks);
  return tokens;
}

/**
 * Retrieve the top-K sections most relevant to `query` across all files.
 *
 * Scoring: BM25 (k1≈1.5, b≈0.75) over each section's tokens, where the
 * section's heading is up-weighted ~3x relative to its body.
 *
 * Returns up to `opts.topK` (default 6) RetrievedSection[] sorted by
 * descending score, with zero-score sections excluded.
 */
export function retrieve(
  query: string,
  files: VaultFile[],
  opts?: { topK?: number },
): RetrievedSection[] {
  const topK = Math.max(0, opts?.topK ?? DEFAULT_TOP_K);
  if (topK === 0) return [];

  // Flatten sections, keeping a parallel record of the owning file, and a
  // fileId -> file map for the back-reference on each RetrievedSection.
  const fileById = new Map<string, VaultFile>();
  const sections: Section[] = [];
  const ownerFile: VaultFile[] = [];
  for (const file of files) {
    fileById.set(file.id, file);
    for (const section of file.sections) {
      sections.push(section);
      ownerFile.push(file);
    }
  }
  if (sections.length === 0) return [];

  // Build the BM25 corpus from the (title-weighted) section token bags.
  const tokenBags = sections.map(sectionTokens);
  const corpus = buildCorpus(tokenBags);
  const queryTerms = tokenize(query);

  // Score every section.
  const scored = sections.map((section, i) => ({
    section,
    file: fileById.get(section.fileId) ?? ownerFile[i]!,
    score: queryTerms.length === 0 ? 0 : bm25Score(queryTerms, i, corpus, DEFAULT_BM25),
  }));

  // Keep only sections with real lexical overlap, best first.
  const hits = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  if (hits.length > 0) return hits;

  // Fallback: the query had no lexical overlap with any section (e.g. an
  // off-topic or out-of-vocabulary question). Rather than return nothing —
  // which would leave the answerer with no context to cite — we hand back a
  // cheap default: the shortest sections (most likely to be concise,
  // overview-style chunks), marked with score 0 to signal "no real match".
  return sections
    .map((section, i) => ({ section, file: fileById.get(section.fileId) ?? ownerFile[i]! }))
    .sort((a, b) => a.section.md.length - b.section.md.length)
    .slice(0, topK)
    .map((s) => ({ ...s, score: 0 }));
}
