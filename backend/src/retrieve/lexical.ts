/* ============================================================
   LEXICAL — tokenization + BM25 scoring primitives.
   Pure, dependency-free building blocks for the retriever:
   turn text into normalized tokens, then score a query against
   a corpus of token bags with classic Okapi BM25. No embeddings,
   no I/O — runs with zero API keys.
   ============================================================ */

/** A small, deliberately conservative English stopword set.
 *  We keep it short so domain terms are never accidentally dropped. */
const STOPWORDS = new Set<string>([
  "the", "a", "an", "and", "or", "but", "if", "of", "to", "in", "on", "at",
  "by", "for", "with", "about", "as", "is", "are", "was", "were", "be", "been",
  "being", "it", "its", "this", "that", "these", "those", "from", "into",
  "than", "then", "so", "such", "can", "will", "would", "should", "could",
  "do", "does", "did", "how", "what", "why", "when", "where", "which", "who",
  "we", "you", "i", "they", "he", "she", "them", "his", "her", "their", "our",
  "not", "no", "yes", "there", "here", "out", "up", "down", "over", "under",
]);

/** Strip common markdown punctuation/structure to plain inline text.
 *  We only need to neutralize markdown that would otherwise glue onto
 *  tokens (links, emphasis, code fences, headings); tokenization's
 *  non-alphanumeric split handles the rest. */
function stripMarkdown(text: string): string {
  return (text || "")
    .replace(/```[\s\S]*?```/g, " ")   // fenced code blocks
    .replace(/`[^`]*`/g, " ")          // inline code
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, " $1 ") // images/links -> keep label
    .replace(/[#>*_~`|-]+/g, " ");     // headings, emphasis, tables, rules
}

/** Light stemming: collapse a few common English suffixes so that
 *  "neurons"/"neuron" and "affecting"/"affect" match. Intentionally
 *  crude (no Porter stemmer) — order matters: longest suffix first. */
function stem(tok: string): string {
  if (tok.length > 5 && tok.endsWith("ing")) return tok.slice(0, -3); // running -> runn
  if (tok.length > 4 && tok.endsWith("es")) return tok.slice(0, -2);  // matches -> match
  if (tok.length > 3 && tok.endsWith("s") && !tok.endsWith("ss")) return tok.slice(0, -1); // rods -> rod
  return tok;
}

/** Normalize free text into scoring tokens:
 *  lowercase -> strip markdown -> split on non-alphanumerics ->
 *  drop stopwords -> drop length < 2 -> light stem. */
export function tokenize(text: string): string[] {
  const cleaned = stripMarkdown((text || "").toLowerCase());
  const out: string[] = [];
  for (const raw of cleaned.split(/[^a-z0-9]+/)) {
    if (raw.length < 2) continue;        // drop single chars + empties
    if (STOPWORDS.has(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/** A document prepared for BM25: its token bag + length. */
export interface ScoredDoc {
  tokens: string[];
  length: number;
}

/** Tunable BM25 parameters. */
export interface Bm25Params {
  /** Term-frequency saturation (typical 1.2–2.0). */
  k1: number;
  /** Length-normalization strength (0 = none, 1 = full). */
  b: number;
}

export const DEFAULT_BM25: Bm25Params = { k1: 1.5, b: 0.75 };

/** Precomputed corpus statistics shared across all queries. */
export interface Bm25Corpus {
  docs: ScoredDoc[];
  /** Document frequency: how many docs contain each term. */
  df: Map<string, number>;
  /** Average document length, in tokens. */
  avgdl: number;
  /** Number of documents. */
  N: number;
}

/** Build per-corpus statistics (df, avg length) from token bags. */
export function buildCorpus(tokenBags: string[][]): Bm25Corpus {
  const docs: ScoredDoc[] = tokenBags.map((tokens) => ({ tokens, length: tokens.length }));
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const doc of docs) {
    totalLen += doc.length;
    for (const t of new Set(doc.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = docs.length;
  const avgdl = N > 0 ? totalLen / N : 0;
  return { docs, df, avgdl, N };
}

/** Probabilistic IDF with the standard +0.5 smoothing; floored at 0 so a
 *  term in more than half the corpus can never push a score negative. */
function idf(term: string, corpus: Bm25Corpus): number {
  const n = corpus.df.get(term) ?? 0;
  return Math.max(0, Math.log((corpus.N - n + 0.5) / (n + 0.5) + 1));
}

/** Score one document (by index) against the query terms with BM25. */
export function bm25Score(
  queryTerms: string[],
  docIndex: number,
  corpus: Bm25Corpus,
  params: Bm25Params = DEFAULT_BM25,
): number {
  const doc = corpus.docs[docIndex];
  if (!doc || doc.length === 0) return 0;

  // Term frequencies within this document.
  const tf = new Map<string, number>();
  for (const t of doc.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);

  const { k1, b } = params;
  let score = 0;
  for (const term of new Set(queryTerms)) {
    const f = tf.get(term) ?? 0;
    if (f === 0) continue;
    const numerator = f * (k1 + 1);
    const denominator = f + k1 * (1 - b + b * (doc.length / (corpus.avgdl || 1)));
    score += idf(term, corpus) * (numerator / denominator);
  }
  return score;
}
