/* ============================================================
   CHUNKER — turn raw markdown into a VaultFile of Section chunks.
   This is the core ingest entry point used by the API and CLI.
   ============================================================ */

import type { Section, VaultFile, SplitPreview } from "../types.js";
import { detectSplitLevel, splitByLevel, headingLevelsPresent } from "./markdown.js";

let _fileSeq = 0;

function slug(s: string): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

/** Derive a human file name from a filename + content (non-CLO H1 wins). */
export function deriveName(filename: string, md: string): string {
  const h1 = (md || "").match(/^\s*#\s+(.+?)\s*#*\s*$/m);
  if (h1 && !/^\s*CLOs?\s*\d+/i.test(h1[1]!)) return h1[1]!.trim();
  const base = (filename || "").replace(/\.(md|markdown|txt)$/i, "").replace(/[_-]+/g, " ").trim();
  return (
    base
      .replace(/^\s*W(?:eek)?\s*\d+\s*[·:\-–]?\s*/i, "")
      .replace(/^\s*CLOs?\s*\d+\s*[:\-–]?\s*/i, "")
      .trim() || base || "Untitled note"
  );
}

/** Detect a week number from a filename or content. */
export function detectWeek(filename: string, md: string): number | null {
  const m =
    (filename || "").match(/\bW(?:eek)?[ _-]?(\d+)/i) || (md || "").match(/Week\s*(\d+)/i);
  return m ? parseInt(m[1]!, 10) : null;
}

export interface BuildFileInput {
  id?: string;
  name: string;
  week?: number | null;
  md: string;
  /** Force a split level; omit/undefined to auto-detect. */
  level?: number | null;
}

/** Build a VaultFile (with Section chunks) from raw markdown. */
export function buildFile(input: BuildFileInput): VaultFile {
  const { name, md } = input;
  const week = input.week ?? null;
  const fileId = input.id || `${slug(name) || "file"}-${++_fileSeq}`;
  const level = input.level !== undefined ? input.level : detectSplitLevel(md);
  const { preMd, sections: rawSections } = splitByLevel(md, level);

  // No sections → treat the whole file as a single section.
  if (rawSections.length === 0) {
    const only: Section = {
      id: `${fileId}-s0`,
      fileId,
      cloNum: null,
      label: "C1",
      title: name,
      md: (preMd || md).trim(),
    };
    return { id: fileId, name, week, splitLevel: level, preMd: "", sections: [only] };
  }

  const sections: Section[] = rawSections.map((s, idx) => ({
    id: `${fileId}-s${idx}`,
    fileId,
    cloNum: s.cloNum,
    label: s.cloNum !== null ? `C${s.cloNum}` : `C${idx + 1}`,
    title: s.title || (s.cloNum !== null ? `CLO ${s.cloNum}` : name),
    md: s.md,
  }));

  return { id: fileId, name, week, splitLevel: level, preMd, sections };
}

/** Cheap preview of how a file would split — drives the import "detect & adjust" UI. */
export function previewSplit(md: string, level?: number | null): SplitPreview {
  const detectedLevel = detectSplitLevel(md);
  const useLevel = level !== undefined ? level : detectedLevel;
  const { sections } = splitByLevel(md, useLevel);
  return {
    levelsPresent: headingLevelsPresent(md),
    detectedLevel: useLevel,
    sections: sections.map((s) => ({ cloNum: s.cloNum, title: s.title })),
  };
}
