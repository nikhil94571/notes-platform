/* ============================================================
   SHARED TYPES — the domain model + API contract.
   This file is the single source of truth that every module
   (ingest, retrieve, answer, api) and the frontend code against.
   Keep it dependency-free so it can be imported anywhere.
   ============================================================ */

// ---------------------------------------------------------------
// Ingest / vault domain
// ---------------------------------------------------------------

/** One self-contained section of a note — the retrieval + citation unit.
 *  "CLO" is the user's name for this; the platform treats it generically.
 *  A section maps 1:1 to a Claude Citations `document` block at query time. */
export interface Section {
  /** Stable id, unique within a vault. */
  id: string;
  /** Owning file id. */
  fileId: string;
  /** CLO number if the heading matched `CLO N` / `CLOs N–M`, else null. */
  cloNum: number | null;
  /** Short display label, e.g. "C17" or "C3" (index-based fallback). */
  label: string;
  /** Heading text (without the `CLO N:` prefix). */
  title: string;
  /** Raw markdown body of the section (excludes the heading line). */
  md: string;
}

/** One imported markdown file. The file is the "folder"; sections are children. */
export interface VaultFile {
  id: string;
  name: string;
  week: number | null;
  /** Heading level the file was split at (1–6), or null if no headings. */
  splitLevel: number | null;
  /** Markdown appearing before the first section heading (intro/banner). */
  preMd: string;
  sections: Section[];
}

// ---------------------------------------------------------------
// Ingest — staging (detect-and-preview before commit)
// ---------------------------------------------------------------

/** A lightweight preview of how a file would split — drives the import UI. */
export interface SplitPreview {
  /** Heading levels present in the document (sorted ascending). */
  levelsPresent: number[];
  /** The auto-detected level to split at, or null if no headings. */
  detectedLevel: number | null;
  /** Section previews at the chosen level. */
  sections: Array<{ cloNum: number | null; title: string }>;
}

// ---------------------------------------------------------------
// Retrieval
// ---------------------------------------------------------------

/** A section selected by the retriever as relevant to a query. */
export interface RetrievedSection {
  section: Section;
  file: VaultFile;
  /** Retriever score (higher = more relevant). Implementation-defined scale. */
  score: number;
}

// ---------------------------------------------------------------
// Answering / citations
// ---------------------------------------------------------------

/** Where a cited span lives. Resolved from the Citations API char_location. */
export interface Citation {
  /** Section this citation points into. */
  sectionId: string;
  fileId: string;
  /** Display label, e.g. "W4·C17" (week + CLO), or section label fallback. */
  label: string;
  /** Verbatim quoted text (guaranteed to appear in the section md). */
  citedText: string;
  /** Char offsets within the section md the model was given (0-indexed, end exclusive). */
  startChar: number;
  endChar: number;
}

/** Classification of a claim that is NOT grounded in a note. */
export type UngroundedKind = "inference" | "gk";

/** One sentence (or claim) of an answer, with its supporting citations. */
export interface AnswerSentence {
  text: string;
  /** Note-grounded citations supporting this sentence (may be empty). */
  citations: Citation[];
  /** If the sentence has no note citation, why: inference vs general knowledge. */
  ungrounded?: UngroundedKind;
}

export type AnswerMode = "full" | "notesOnly";
export type Confidence = "high" | "medium" | "low";

/** The full structured answer returned to the client. */
export interface AnswerResult {
  mode: AnswerMode;
  sentences: AnswerSentence[];
  confidence: Confidence;
  /** Human-readable rationale for the confidence level. */
  reason: string;
  /** Optional note shown when notes-only mode stopped short of the question. */
  boundary?: string;
  /** Distinct source sections cited. */
  sources: number;
  /** Sections the retriever surfaced, for the "searched your notes" UI. */
  retrieved: Array<{ label: string; title: string }>;
  /** Token usage + estimated cost, when available (real provider only). */
  usage?: AnswerUsage;
}

export interface AnswerUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  /** Estimated USD cost for this single message. */
  estimatedCostUsd: number;
  model: string;
}

// ---------------------------------------------------------------
// Answer provider interface — the seam between mock and real Claude.
// ---------------------------------------------------------------

export interface AnswerRequest {
  question: string;
  retrieved: RetrievedSection[];
  mode: AnswerMode;
}

export interface AnswerProvider {
  readonly name: string;
  answer(req: AnswerRequest): Promise<AnswerResult>;
}

// ---------------------------------------------------------------
// HTTP API contract (request/response bodies)
// ---------------------------------------------------------------

export interface IngestFileInput {
  name?: string;
  week?: number | null;
  /** Force a split level; omit to auto-detect. */
  level?: number | null;
  content: string;
}

export interface IngestRequest {
  files: IngestFileInput[];
}

export interface IngestResponse {
  files: VaultFile[];
}

export interface PreviewRequest {
  content: string;
  /** Optional override level for the preview. */
  level?: number | null;
}

export type PreviewResponse = SplitPreview;

export interface VaultResponse {
  files: VaultFile[];
}

export interface ChatRequest {
  question: string;
  /** Restrict retrieval to these file ids; omit/empty = whole vault. */
  fileIds?: string[];
  mode?: AnswerMode;
}

export type ChatResponse = AnswerResult;

export interface ApiError {
  error: string;
}
