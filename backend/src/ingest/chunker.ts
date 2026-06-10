/* ============================================================
   CHUNKER — turn raw markdown into a VaultFile of Section chunks.
   This is the core ingest entry point used by the API and CLI.
   ============================================================ */

import type { Section, VaultFile, SplitPreview, NavNode } from "../types.js";
import {
  detectSplitLevel,
  splitByLevels,
  headingLevelsPresent,
  type TreeNode,
} from "./markdown.js";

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
  /** Force one or more split levels (nested); omit to auto-detect a single level. */
  levels?: number[];
  /** @deprecated single-level alias; use `levels`. */
  level?: number | null;
}

/** Resolve the levels to split at: explicit `levels`, else legacy `level`,
 *  else the auto-detected single level. Empty array = no headings. */
function resolveLevels(input: BuildFileInput): number[] {
  if (input.levels && input.levels.length) return [...new Set(input.levels)].sort((a, b) => a - b);
  if (input.level !== undefined && input.level !== null) return [input.level];
  const d = detectSplitLevel(input.md);
  return d === null ? [] : [d];
}

/** Walk the raw tree depth-first, assigning ids and producing (a) the flat
 *  Section list for retrieval/citations and (b) the nested NavNode tree.
 *  A node becomes a Section iff it has body text or is a leaf (so it's always
 *  jump-able); a node with children renders as a folder (and is also clickable
 *  when it carries its own Section). */
function buildTree(
  fileId: string,
  roots: TreeNode[],
): { sections: Section[]; nav: NavNode[] } {
  const sections: Section[] = [];
  let navSeq = 0;

  const walk = (node: TreeNode): NavNode => {
    const navId = `${fileId}-n${navSeq++}`;
    const hasBody = node.body.trim().length > 0;
    const isLeaf = node.children.length === 0;
    let sectionId: string | undefined;
    if (hasBody || isLeaf) {
      sectionId = `${fileId}-s${sections.length}`;
      sections.push({
        id: sectionId,
        fileId,
        cloNum: node.cloNum,
        // CLO number when the heading was "CLO N"; otherwise a POSITIONAL
        // marker "§<n>" — deliberately not "C<n>", so an index-based label can't
        // be mistaken for a real CLO number.
        label: node.cloNum !== null ? `C${node.cloNum}` : `§${sections.length + 1}`,
        title: node.title,
        level: node.level,
        md: node.body,
      });
    }
    return {
      id: navId,
      title: node.title,
      cloNum: node.cloNum,
      label: node.cloNum !== null ? `C${node.cloNum}` : node.title,
      level: node.level,
      sectionId,
      children: node.children.map(walk),
    };
  };

  const nav = roots.map(walk);
  return { sections, nav };
}

/** Build a VaultFile (flat Sections + nested nav) from raw markdown. */
export function buildFile(input: BuildFileInput): VaultFile {
  const { name, md } = input;
  const week = input.week ?? null;
  const fileId = input.id || `${slug(name) || "file"}-${++_fileSeq}`;
  const levels = resolveLevels(input);
  const { preMd, tree } = splitByLevels(md, levels);

  // No headings at the chosen levels → whole file becomes one section.
  if (tree.length === 0) {
    const only: Section = {
      id: `${fileId}-s0`,
      fileId,
      cloNum: null,
      label: "§1",
      title: name,
      level: 0,
      md: (preMd || md).trim(),
    };
    return {
      id: fileId,
      name,
      week,
      splitLevels: [],
      splitLevel: null,
      preMd: "",
      sections: [only],
      nav: [{ id: `${fileId}-n0`, title: name, cloNum: null, label: name, level: 0, sectionId: only.id, children: [] }],
    };
  }

  const { sections, nav } = buildTree(fileId, tree);
  return {
    id: fileId,
    name,
    week,
    splitLevels: levels,
    splitLevel: levels[0] ?? null,
    preMd,
    sections,
    nav,
  };
}

/** Preview of how a file would split — drives the import "detect & adjust" UI. */
export function previewSplit(md: string, levels?: number[]): SplitPreview {
  const detectedLevel = detectSplitLevel(md);
  const selected =
    levels && levels.length ? [...new Set(levels)].sort((a, b) => a - b) : detectedLevel === null ? [] : [detectedLevel];
  const file = buildFile({ id: "preview", name: "preview", md, levels: selected });
  return {
    levelsPresent: headingLevelsPresent(md),
    detectedLevel,
    selectedLevels: selected,
    tree: file.nav,
    sectionCount: file.sections.length,
  };
}
