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
  /** Heading level (1–6) this section's heading was at. */
  level: number;
  /** Raw markdown body of the section (excludes the heading line). */
  md: string;
}

/** A node in a file's navigation tree. When the user splits at several heading
 *  levels (e.g. H1+H2), intermediate levels become folders and the deepest
 *  becomes the clickable leaf. A node is "clickable" (jumps to a Section in the
 *  reader) iff it has a `sectionId`; a node with `children` is a folder. A node
 *  can be both (a content-bearing heading that also has sub-headings). */
export interface NavNode {
  id: string;
  title: string;
  cloNum: number | null;
  label: string;
  /** Heading level (1–6). */
  level: number;
  /** Present iff this node has its own body text → a Section to jump to. */
  sectionId?: string;
  children: NavNode[];
}

/** One imported markdown file. The file is the "folder"; sections are children. */
export interface VaultFile {
  id: string;
  name: string;
  week: number | null;
  /** Heading levels the file was split at (e.g. [2] or [1,2,3]); [] if none. */
  splitLevels: number[];
  /** @deprecated single-level mirror of splitLevels[0] for back-compat. */
  splitLevel: number | null;
  /** Markdown appearing before the first section heading (intro/banner). */
  preMd: string;
  /** Flat list of all content sections (across every split level), doc order.
   *  This is the retrieval + citation corpus. */
  sections: Section[];
  /** Nested navigation tree over those sections (drives the sidebar). */
  nav: NavNode[];
}

// ---------------------------------------------------------------
// Ingest — staging (detect-and-preview before commit)
// ---------------------------------------------------------------

/** A preview of how a file would split — drives the import "detect & adjust" UI. */
export interface SplitPreview {
  /** Heading levels present in the document (sorted ascending). */
  levelsPresent: number[];
  /** The auto-detected default level, or null if no headings. */
  detectedLevel: number | null;
  /** The levels this preview was built for (defaults to [detectedLevel]). */
  selectedLevels: number[];
  /** Nested preview tree at the selected levels. */
  tree: NavNode[];
  /** Total content sections that would be produced. */
  sectionCount: number;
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
  /** Set only for SUBSTANTIVE uncited claims (a real reasoning jump or outside
   *  fact). Trivial/transitional uncited sentences are left unset by the
   *  classification pass so they don't read as — or count against — grounding. */
  ungrounded?: UngroundedKind;
  /** For a flagged inference/gk sentence: a one-clause explanation of what is
   *  being inferred or added and why it goes beyond the notes. */
  explanation?: string;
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
  /** Present when strict-review mode ran a verification pass over this answer. */
  review?: ReviewResult;
}

// ---------------------------------------------------------------
// Strict review — a verification pass over a generated answer.
// Mirrors the /hps310 skill's "verify" stage: each claim is checked
// against its cited source (does the quote actually support it?) and
// for factual soundness. Runs only when the user enables review mode.
// ---------------------------------------------------------------

export type ReviewVerdict = "supported" | "partial" | "unsupported";

/** Verdict for one answer sentence. */
export interface SentenceReview {
  /** Index into AnswerResult.sentences. */
  index: number;
  verdict: ReviewVerdict;
  /** Brief reviewer note (why partial/unsupported; empty when clean). */
  note: string;
}

export interface ReviewResult {
  /** Model that performed the review. */
  model: string;
  /** Per-sentence verdicts (claim-bearing sentences). */
  sentences: SentenceReview[];
  /** Count of sentences judged fully supported. */
  supported: number;
  /** Count of claim-bearing sentences reviewed. */
  total: number;
  /** One-line overall assessment. */
  summary: string;
  /** Token usage + estimated cost of the review pass. */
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

/** One prior exchange in a conversation — the user's question and the tutor's
 *  answer as plain text. Sent with follow-ups so the tutor has context and so a
 *  referring follow-up ("explain that more") can be resolved for retrieval. */
export interface ChatTurn {
  question: string;
  answer: string;
}

export interface AnswerRequest {
  question: string;
  retrieved: RetrievedSection[];
  mode: AnswerMode;
  /** Recent prior turns (oldest→newest) for conversational context. */
  history?: ChatTurn[];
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
  /** Force one or more split levels (nested); omit to auto-detect a single level. */
  levels?: number[];
  /** @deprecated single-level alias; use `levels`. */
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
  /** Optional override levels for the preview (nested); omit to auto-detect. */
  levels?: number[];
  /** @deprecated single-level alias; use `levels`. */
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
  /** When true, run a strict verification pass over the answer. */
  review?: boolean;
  /** Recent prior turns (oldest→newest) for conversational memory. The client
   *  caps how many it sends; the server also trims defensively. */
  history?: ChatTurn[];
}

export type ChatResponse = AnswerResult;

export interface ApiError {
  error: string;
}
