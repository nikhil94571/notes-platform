/* ============================================================
   MARKDOWN — heading parsing + heading-level section splitting.
   Ported from the frontend prototype (md.jsx) so the backend and
   client split notes identically. Pure functions, no I/O.
   ============================================================ */

export interface Heading {
  level: number;
  text: string;
}

const HEAD_RE = /^\s*(#{1,6})(?!#)\s+(.+?)\s*#*\s*$/;

/** Extract every ATX heading (level + text) from markdown. */
export function getHeadings(md: string): Heading[] {
  const out: Heading[] = [];
  (md || "").replace(/\r\n/g, "\n").split("\n").forEach((line) => {
    const m = line.match(HEAD_RE);
    if (m) out.push({ level: m[1]!.length, text: m[2]!.trim() });
  });
  return out;
}

/** Distinct heading levels present, ascending (e.g. [1, 2, 3]). */
export function headingLevelsPresent(md: string): number[] {
  return [...new Set(getHeadings(md).map((h) => h.level))].sort((a, b) => a - b);
}

/** Pick the most sensible heading level to split a file into sections.
 *  Ladder: (1) the level whose headings most look like CLOs, else
 *  (2) the shallowest level occurring at least twice, else
 *  (3) the shallowest heading present. Returns null if no headings. */
export function detectSplitLevel(md: string): number | null {
  const heads = getHeadings(md);
  if (heads.length === 0) return null;

  const byLevel: Record<number, { count: number; clo: number }> = {};
  for (const h of heads) {
    const b = (byLevel[h.level] ||= { count: 0, clo: 0 });
    b.count++;
    if (/^CLOs?\s*\d+/i.test(h.text)) b.clo++;
  }

  // 1) prefer a level whose headings look like CLOs (most CLO hits wins; ties → shallower)
  let best: number | null = null;
  for (const lvl of Object.keys(byLevel).map(Number)) {
    const b = byLevel[lvl]!;
    if (b.clo > 0 && (best === null || b.clo > byLevel[best]!.clo || (b.clo === byLevel[best]!.clo && lvl < best))) {
      best = lvl;
    }
  }
  if (best !== null) return best;

  // 2) else the shallowest level that occurs at least twice
  let cand: number | null = null;
  for (const lvl of Object.keys(byLevel).map(Number).sort((a, b) => a - b)) {
    if (cand === null && byLevel[lvl]!.count >= 2) cand = lvl;
  }
  if (cand !== null) return cand;

  // 3) else the shallowest heading present
  return Math.min(...heads.map((h) => h.level));
}

export interface ParsedTitle {
  cloNum: number | null;
  title: string;
}

/** Parse a heading into an optional CLO number + clean title. Flexible about the
 *  CLO convention — case-insensitive, tolerant of separators around the number:
 *  "CLO 17: Title", "clo 17", "CLO: 17", "CLO#17", "CLO17.", "C.L.O 17",
 *  "CLOs 3–5: Title" (plural + en/em-dash range). For a range, the first number
 *  wins. Plain headings → cloNum = null. */
export function parseSectionTitle(raw: string): ParsedTitle {
  const m = raw.match(
    /^\s*C\.?\s*L\.?\s*Os?[\s:#.)\-–—]*(\d+)(?:\s*[–—-]\s*\d+)?[\s:.)\-–—]*(.*)$/i,
  );
  if (m) {
    const num = parseInt(m[1]!, 10);
    const rest = (m[2] || "").trim();
    return { cloNum: num, title: rest || `CLO ${num}` };
  }
  return { cloNum: null, title: raw.trim() };
}

export interface SplitResult {
  /** Markdown before the first section heading (intro/banner). */
  preMd: string;
  sections: Array<{ cloNum: number | null; title: string; md: string }>;
}

/** Split markdown into sections at headings of exactly `level`.
 *  level === null → whole document as preMd, no sections. */
export function splitByLevel(md: string, level: number | null): SplitResult {
  if (level === null) return { preMd: (md || "").trim(), sections: [] };

  const lines = (md || "").replace(/\r\n/g, "\n").split("\n");
  const re = new RegExp("^\\s*#{" + level + "}(?!#)\\s+(.+?)\\s*#*\\s*$");
  const pre: string[] = [];
  const sections: Array<{ cloNum: number | null; title: string; lines: string[] }> = [];
  let cur: { cloNum: number | null; title: string; lines: string[] } | null = null;

  for (const line of lines) {
    const m = line.match(re);
    if (m) {
      const { cloNum, title } = parseSectionTitle(m[1]!.trim());
      cur = { cloNum, title, lines: [] };
      sections.push(cur);
    } else if (cur) {
      cur.lines.push(line);
    } else {
      pre.push(line);
    }
  }

  return {
    preMd: pre.join("\n").trim(),
    sections: sections.map((s) => ({ cloNum: s.cloNum, title: s.title, md: s.lines.join("\n").trim() })),
  };
}

/** A node in the raw split tree (pre-id-assignment). */
export interface TreeNode {
  level: number;
  cloNum: number | null;
  title: string;
  /** This heading's own body text (up to the next selected heading); excludes
   *  child nodes' content but DOES include non-selected deeper headings. */
  body: string;
  children: TreeNode[];
}

export interface MultiSplitResult {
  preMd: string;
  tree: TreeNode[];
}

/** Split markdown into a NESTED tree at several heading levels at once.
 *  e.g. levels [1,2] → H1 nodes containing H2 nodes. Headings at levels NOT in
 *  `levels` stay as body text of their nearest enclosing selected node, so they
 *  render inside the chunk. Order-preserving; lossless (every line lands either
 *  in `preMd` or some node's body). */
export function splitByLevels(md: string, levels: number[]): MultiSplitResult {
  const sel = [...new Set(levels)].filter((l) => l >= 1 && l <= 6).sort((a, b) => a - b);
  if (sel.length === 0) return { preMd: (md || "").trim(), tree: [] };
  const selSet = new Set(sel);
  const lines = (md || "").replace(/\r\n/g, "\n").split("\n");

  const roots: TreeNode[] = [];
  const pre: string[] = [];
  const stack: TreeNode[] = []; // open ancestors, deepest last

  for (const line of lines) {
    const m = line.match(HEAD_RE);
    const lvl = m ? m[1]!.length : 0;
    if (m && selSet.has(lvl)) {
      const { cloNum, title } = parseSectionTitle(m[2]!.trim());
      const node: TreeNode = { level: lvl, cloNum, title, body: "", children: [] };
      // A new heading at level `lvl` closes any open node at the same-or-deeper level.
      while (stack.length && stack[stack.length - 1]!.level >= lvl) stack.pop();
      if (stack.length) stack[stack.length - 1]!.children.push(node);
      else roots.push(node);
      stack.push(node);
    } else if (stack.length) {
      const top = stack[stack.length - 1]!;
      top.body += (top.body ? "\n" : "") + line;
    } else {
      pre.push(line);
    }
  }

  const trim = (n: TreeNode): void => {
    n.body = n.body.trim();
    n.children.forEach(trim);
  };
  roots.forEach(trim);
  return { preMd: pre.join("\n").trim(), tree: roots };
}
