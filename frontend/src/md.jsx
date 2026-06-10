/* ============================================================
   MD — markdown engine: parse → blocks, render → React
   Supports: headings, paragraphs, **bold** *italic* `code`
   ~~strike~~ [links](), nested ordered/unordered lists,
   > blockquotes, ``` fenced code, | tables |, --- rules.
   Also: splitByLevel() pulls heading sections out of a file.
   ============================================================ */
import React from "react";

// ---- inline ----
export function stripInline(t) {
  return (t || "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ").trim();
}
export function normalizeQuote(t) { return stripInline(t); }

const INLINE_RE = /(\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_|`([^`]+)`|~~([^~]+)~~|\[([^\]]+)\]\(([^)]+)\))/g;
export function renderInline(text) {
  if (text == null) return null;
  const out = []; let last = 0, m, key = 0;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[2] != null) out.push(<strong key={key++}>{m[2]}</strong>);
    else if (m[3] != null) out.push(<strong key={key++}>{m[3]}</strong>);
    else if (m[4] != null) out.push(<em key={key++}>{m[4]}</em>);
    else if (m[5] != null) out.push(<em key={key++}>{m[5]}</em>);
    else if (m[6] != null) out.push(<code key={key++} className="md-code">{m[6]}</code>);
    else if (m[7] != null) out.push(<s key={key++}>{m[7]}</s>);
    else if (m[8] != null) out.push(<a key={key++} href={m[9]} target="_blank" rel="noopener noreferrer">{m[8]}</a>);
    last = INLINE_RE.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// ---- sentence split (for source-panel quote highlighting only) ----
export function splitSentences(text) {
  const parts = (text || "").match(/[^.!?]+(?:[.!?]+["')\]]*|$)/g);
  return (parts || [text]).map(p => p.trim()).filter(Boolean);
}

// ---- block parser ----
const indentOf = (l) => l.match(/^(\s*)/)[1].replace(/\t/g, "    ").length;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function isBlockStart(line) {
  return /^\s*#{1,6}\s+/.test(line) || /^\s*```/.test(line) || /^\s*>\s?/.test(line) ||
    LIST_RE.test(line) || /^\s*([-*_])\1\1+\s*$/.test(line) || /^\s*\|.*\|/.test(line);
}

function parseList(lines, start, lineStart) {
  const base = indentOf(lines[start]);
  const ordered = /\d/.test(lines[start].match(LIST_RE)[2]);
  const items = []; let i = start;
  // char offset at a line index — for per-item source ranges so the SourcePanel
  // can highlight only the cited bullet. For an index past the last line (an item
  // that runs to the END of the section) return the end of the source, NOT 0 —
  // else the item's _end collapses to 0 and the overlap test (`_end > rangeStart`)
  // wrongly fails, so a citation ending the section never highlights.
  const srcEnd = lines.reduce((a, l) => a + l.length + 1, 0);
  const charAt = (k) => (lineStart && lineStart[k] != null ? lineStart[k] : srcEnd);
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*$/.test(l)) {
      if (i + 1 < lines.length && LIST_RE.test(lines[i + 1]) && indentOf(lines[i + 1]) >= base) { i++; continue; }
      break;
    }
    const m = l.match(LIST_RE);
    if (!m) break;
    const ind = indentOf(l);
    if (ind < base) break;
    if (ind > base) {
      const { block, next } = parseList(lines, i, lineStart);
      if (items.length) { items[items.length - 1].children = block; items[items.length - 1]._end = charAt(next); }
      i = next; continue;
    }
    items.push({ text: m[3].trim(), children: null, _start: charAt(i), _end: charAt(i + 1) });
    i++;
  }
  return { block: { type: "list", ordered, items }, next: i };
}

export function parseBlocks(md) {
  const src = (md || "").replace(/\r\n/g, "\n");
  const lines = src.split("\n");
  // char offset at the start of each line (lineStart[i]) so blocks can carry
  // source ranges — used by the SourcePanel to highlight cited char spans.
  const lineStart = []; { let off = 0; for (let k = 0; k < lines.length; k++) { lineStart[k] = off; off += lines[k].length + 1; } }
  const blocks = []; let i = 0;
  const push = (b, startLine, endLine) => {
    b._start = lineStart[startLine] != null ? lineStart[startLine] : 0;
    b._end = endLine < lines.length ? (lineStart[endLine] != null ? lineStart[endLine] : src.length) : src.length;
    blocks.push(b);
  };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) { i++; continue; }
    const _s = i;

    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      const lang = fence[1].trim(); const buf = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
      i++; push({ type: "code", lang, code: buf.join("\n") }, _s, i); continue;
    }
    if (/^\s*([-*_])\1\1+\s*$/.test(line)) { push({ type: "hr" }, _s, i + 1); i++; continue; }

    const h = line.match(/^\s*(#{1,6})\s+(.*)$/);
    if (h) { push({ type: "heading", level: h[1].length, text: h[2].replace(/\s*#+\s*$/, "").trim() }, _s, i + 1); i++; continue; }

    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
      push({ type: "blockquote", blocks: parseBlocks(buf.join("\n")) }, _s, i); continue;
    }

    if (/^\s*\|.*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const cells = (s) => s.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const head = cells(line); const rows = []; i += 2;
      while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) { rows.push(cells(lines[i].trim())); i++; }
      push({ type: "table", head, rows }, _s, i); continue;
    }

    if (LIST_RE.test(line)) { const { block, next } = parseList(lines, i, lineStart); push(block, _s, next); i = next; continue; }

    const buf = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) { buf.push(lines[i].trim()); i++; }
    push({ type: "paragraph", text: buf.join(" ") }, _s, i);
  }
  return blocks;
}

// ---- headings & heading-level splitting ----
const HEAD_RE = /^\s*(#{1,6})(?!#)\s+(.+?)\s*#*\s*$/;
export function getHeadings(md) {
  const out = [];
  (md || "").replace(/\r\n/g, "\n").split("\n").forEach(line => {
    const m = line.match(HEAD_RE);
    if (m) out.push({ level: m[1].length, text: m[2].trim() });
  });
  return out;
}
export function headingLevelsPresent(md) {
  return [...new Set(getHeadings(md).map(h => h.level))].sort((a, b) => a - b);
}
// pick the most sensible heading level to split a file into sections
export function detectSplitLevel(md) {
  const heads = getHeadings(md);
  if (heads.length === 0) return null;
  const byLevel = {};
  heads.forEach(h => {
    const b = byLevel[h.level] || (byLevel[h.level] = { count: 0, clo: 0 });
    b.count++;
    if (/^CLO\s*\d+/i.test(h.text)) b.clo++;
  });
  // 1) prefer a level whose headings look like CLOs
  let best = null;
  Object.keys(byLevel).map(Number).forEach(l => {
    const b = byLevel[l];
    if (b.clo > 0 && (best == null || b.clo > byLevel[best].clo || (b.clo === byLevel[best].clo && l < best))) best = l;
  });
  if (best != null) return best;
  // 2) else the shallowest level that occurs at least twice
  let cand = null;
  Object.keys(byLevel).map(Number).sort((a, b) => a - b).forEach(l => { if (cand == null && byLevel[l].count >= 2) cand = l; });
  if (cand != null) return cand;
  // 3) else the shallowest heading present
  return Math.min(...heads.map(h => h.level));
}
function parseSectionTitle(raw) {
  const m = raw.match(/^CLO\s*(\d+)\s*[:.\-–—]?\s*(.*)$/i);
  if (m) return { cloNum: parseInt(m[1], 10), title: (m[2] || ("CLO " + m[1])).trim() };
  return { cloNum: null, title: raw.trim() };
}
// split markdown into sections at headings of exactly `level`
export function splitByLevel(md, level) {
  if (level == null) return { preMd: (md || "").trim(), sections: [] };
  const lines = (md || "").replace(/\r\n/g, "\n").split("\n");
  const re = new RegExp("^\\s*#{" + level + "}(?!#)\\s+(.+?)\\s*#*\\s*$");
  const pre = []; const sections = []; let cur = null;
  for (const line of lines) {
    const m = line.match(re);
    if (m) { const { cloNum, title } = parseSectionTitle(m[1].trim()); cur = { cloNum, title, lines: [] }; sections.push(cur); }
    else if (cur) cur.lines.push(line);
    else pre.push(line);
  }
  return { preMd: pre.join("\n").trim(), sections: sections.map(s => ({ cloNum: s.cloNum, title: s.title, md: s.lines.join("\n").trim() })) };
}

// ---- renderer ----
function MDList({ block, hl }) {
  const Tag = block.ordered ? "ol" : "ul";
  return (
    <Tag className="md-list">
      {block.items.map((it, i) => {
        const norm = hl ? normalizeQuote(it.text) : null;
        const isHl = hl && hl.quotes.indexOf(norm) !== -1;
        const inner = <>{renderInline(it.text)}{it.children && <MDList block={it.children} hl={hl} />}</>;
        if (!isHl) return <li key={i}>{inner}</li>;
        const isActive = norm === hl.active;
        return (
          <li key={i} className={"sent " + (isActive ? "hl-active" : "hl")} ref={(el) => hl.setRef(norm, el)}>
            {inner}
          </li>
        );
      })}
    </Tag>
  );
}

function MDParagraph({ text, hl }) {
  if (!hl) return <p className="md-p">{renderInline(text)}</p>;
  const sents = splitSentences(text);
  return (
    <p className="md-p">
      {sents.map((s, i) => {
        const norm = normalizeQuote(s);
        const isHl = hl.quotes.indexOf(norm) !== -1;
        if (!isHl) return <React.Fragment key={i}>{renderInline(s)}{" "}</React.Fragment>;
        const isActive = norm === hl.active;
        return (
          <span key={i} className={"sent " + (isActive ? "hl-active" : "hl")}
            ref={(el) => hl.setRef(norm, el)}>
            {renderInline(s)}{" "}
          </span>
        );
      })}
    </p>
  );
}

function MDBlock({ b, hl }) {
  switch (b.type) {
    case "heading": { const lvl = Math.min(b.level, 6); const Tag = "h" + lvl; return <Tag className={"md-h md-h" + lvl}>{renderInline(b.text)}</Tag>; }
    case "paragraph": return <MDParagraph text={b.text} hl={hl} />;
    case "list": return <MDList block={b} hl={hl} />;
    case "blockquote": return <blockquote className="md-quote"><Markdown blocks={b.blocks} hl={hl} /></blockquote>;
    case "code": return <pre className="md-pre"><code>{b.code}</code></pre>;
    case "hr": return <hr className="md-hr" />;
    case "table": return (
      <table className="md-table">
        <thead><tr>{b.head.map((h, i) => <th key={i}>{renderInline(h)}</th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{renderInline(c)}</td>)}</tr>)}</tbody>
      </table>
    );
    default: return null;
  }
}

const overlaps = (s, e, rs, re) => s != null && e != null && s < re && e > rs;

// A list rendered with per-ITEM highlighting: only the bullets whose source
// range overlaps the cited span get highlighted (not the whole list block).
// run-top/run-bottom round only the OUTER ends of a contiguous run of
// highlighted siblings, so a run reads as one block while the middle stays flat.
function runCls(isFirstOfRun, isLastOfRun) {
  return (isFirstOfRun ? " run-top" : "") + (isLastOfRun ? " run-bottom" : "");
}

function MDListHl({ block, rs, re, setRef }) {
  const Tag = block.ordered ? "ol" : "ul";
  const items = block.items;
  const hit = (it) => it && overlaps(it._start, it._end, rs, re);
  return (
    <Tag className="md-list">
      {items.map((it, i) => {
        const inner = <>{renderInline(it.text)}{it.children && <MDListHl block={it.children} rs={rs} re={re} setRef={setRef} />}</>;
        if (!hit(it)) return <li key={i}>{inner}</li>;
        return (
          <li key={i} className={"md-hl-block hl-active" + runCls(!hit(items[i - 1]), !hit(items[i + 1]))}
            ref={(el) => { if (el && setRef) setRef(el); }}>
            {inner}
          </li>
        );
      })}
    </Tag>
  );
}

export function Markdown({ blocks, hl }) {
  // Only the ACTIVE citation's span is highlighted (so clicking a chip shows
  // exactly that span, not every sibling). Lists highlight per-item.
  const range = hl && hl.ranges ? hl.ranges[hl.active] : null;
  if (!range) return <>{(blocks || []).map((b, i) => <MDBlock key={i} b={b} hl={hl} />)}</>;
  const [rs, re] = range;
  const bs = blocks || [];
  const hit = (b) => b && b.type !== "list" && overlaps(b._start, b._end, rs, re);
  return (
    <>
      {bs.map((b, i) => {
        if (b.type === "list") return <MDListHl key={i} block={b} rs={rs} re={re} setRef={hl.setRef} />;
        if (overlaps(b._start, b._end, rs, re)) {
          return (
            <div key={i} className={"sent md-hl-block hl-active" + runCls(!hit(bs[i - 1]), !hit(bs[i + 1]))}
              ref={(el) => { if (el && hl.setRef) hl.setRef(el); }}>
              <MDBlock b={b} />
            </div>
          );
        }
        return <MDBlock key={i} b={b} />;
      })}
    </>
  );
}
