/* ============================================================
   UI — icons, chips, confidence, tooltip, nav, toggle
   ============================================================ */
import React, { useState, useEffect, useRef, useLayoutEffect } from "react";
import { Icon } from "./icons.jsx";
import { ungroundedExplainer } from "./data.jsx";
import { Markdown, parseBlocks } from "./md.jsx";

export { Icon };

// ---------- Tooltip layer ----------
// `cite` is a normalized tooltip descriptor:
//   note:       { kind:"note", label, preview }
//   inference:  { kind:"inference", label:"in", preview }
//   gk:         { kind:"gk", label:"gk", preview }
export function TooltipLayer() {
  const [state, setState] = useState(null);
  const ref = useRef(null);
  const [pos, setPos] = useState({ left: 0, top: 0, ax: 20 });
  useEffect(() => {
    const onShow = (e) => setState(e.detail);
    const onHide = () => setState(null);
    window.addEventListener("uitip:show", onShow);
    window.addEventListener("uitip:hide", onHide);
    return () => { window.removeEventListener("uitip:show", onShow); window.removeEventListener("uitip:hide", onHide); };
  }, []);
  useLayoutEffect(() => {
    if (!state || !ref.current) return;
    const tipW = ref.current.offsetWidth, tipH = ref.current.offsetHeight, r = state.rect;
    let left = r.left + r.width / 2 - tipW / 2;
    left = Math.max(10, Math.min(left, window.innerWidth - tipW - 10));
    let top = r.top - tipH - 10;
    const ax = Math.max(12, Math.min(r.left + r.width / 2 - left - 5, tipW - 22));
    setPos({ left, top, ax });
  }, [state]);
  if (!state) return null;
  const c = state.cite;
  const kindLabel = c.kind === "note" ? c.label : c.kind === "inference" ? "Inference" : "General knowledge";
  return (
    <div ref={ref} className="tip show" style={{ left: pos.left, top: pos.top, "--ax": pos.ax + "px" }}>
      <div className="tip-tag">
        {c.kind === "note"
          ? <><span className="tip-label">{c.label}</span> cited source</>
          : <span className="tip-kind">{kindLabel}</span>}
      </div>
      <div className="tip-text">
        {c.kind === "note"
          ? <Markdown blocks={parseBlocks(c.preview)} />
          : c.preview}
      </div>
      {c.kind === "note"
        ? <div className="tip-src">Click to open the highlighted source →</div>
        : <div className="tip-src">Not grounded in your notes</div>}
    </div>
  );
}
export function showTip(cite, el) {
  const r = el.getBoundingClientRect();
  window.dispatchEvent(new CustomEvent("uitip:show", { detail: { cite, rect: { left: r.left, top: r.top, width: r.width, height: r.height } } }));
}
export function hideTip() { window.dispatchEvent(new CustomEvent("uitip:hide")); }

// ---------- Citation chip ----------
// `cite` is one of:
//   note:      { kind:"note", label, citedText, sectionId, fileId, startChar, endChar }
//   ungrounded:{ kind:"inference"|"gk" }
export function Chip({ cite, selected, onOpen }) {
  if (!cite) return null;
  const isNote = cite.kind === "note";
  const cls = isNote ? "note" : cite.kind === "inference" ? "infer" : "gk";
  const shortLabel = cite.kind === "inference" ? "in" : cite.kind === "gk" ? "gk" : cite.label;
  const label = isNote ? cite.label : "[" + shortLabel + "]";
  const tip = isNote
    ? { kind: "note", label: cite.label, preview: cite.citedText }
    : { kind: cite.kind, label: shortLabel, preview: ungroundedExplainer(cite.kind, cite.explanation) };
  return (
    <button
      className={"chip " + cls + (selected ? " sel" : "")}
      onMouseEnter={(e) => showTip(tip, e.currentTarget)}
      onMouseLeave={hideTip}
      onFocus={(e) => showTip(tip, e.currentTarget)}
      onBlur={hideTip}
      onClick={(e) => { hideTip(); onOpen && onOpen(cite, e.currentTarget); }}
      aria-label={isNote ? ("Citation " + cite.label) : (cite.kind + " marker")}
    >{label}</button>
  );
}

// ---------- Confidence (expandable) ----------
// operates on the new sentence shape: { text, citations[], ungrounded? }
export function confCounts(sentences) {
  let grounded = 0, infer = 0, gk = 0;
  let claimCount = 0;
  sentences.forEach(s => {
    const hasNote = s.citations && s.citations.length > 0;
    const isUng = !!s.ungrounded;
    if (!hasNote && !isUng && !(s.text || "").trim()) return; // pure connective whitespace
    claimCount++;
    if (hasNote) grounded++;
    if (s.ungrounded === "inference") infer++;
    if (s.ungrounded === "gk") gk++;
  });
  // connective = uncited sentences that the classifier judged fine (transitions
  // / restatements) — neither cited nor flagged as inference/gk.
  const connective = Math.max(0, claimCount - grounded - infer - gk);
  return { grounded, infer, gk, connective, total: Math.max(claimCount, 1) };
}
const CONF_LABEL = { high: "High", medium: "Medium", low: "Low" };

export function ConfidenceBadge({ level, open, onToggle }) {
  const cls = level === "high" ? "high" : level === "medium" ? "med" : "low";
  return (
    <button className={"conf " + cls + (open ? " open" : "")} onClick={onToggle}
      aria-expanded={open} title="Why this confidence?">
      <span className="cdot" />
      <span className="conf-lvl">{CONF_LABEL[level]} confidence</span>
      <Icon name="chevron" className="conf-chev" />
    </button>
  );
}

export function ConfidenceDetail({ level, reason, sentences }) {
  const { grounded, infer, gk, connective, total } = confCounts(sentences);
  const flagged = infer + gk;
  const sound = Math.max(0, total - flagged); // cited + connective
  const cls = level === "high" ? "high" : level === "medium" ? "med" : "low";
  return (
    <div className={"conf-detail " + cls}>
      <div className="cd-bar"><span style={{ width: Math.round((sound / total) * 100) + "%" }} /></div>
      <p className="cd-reason">{reason}</p>
      <div className="cd-factors">
        <div className="cd-factor ok">
          <Icon name="check" /><span><b>{grounded}</b> of {total} cited to your notes</span>
        </div>
        {connective > 0 && (
          <div className="cd-factor neutral">
            <Icon name="quote" /><span><b>{connective}</b> connecting / restating {connective === 1 ? "statement" : "statements"} <i>(no citation needed)</i></span>
          </div>
        )}
        {infer > 0 && (
          <div className="cd-factor inf">
            <span className="cd-glyph">in</span><span><b>{infer}</b> {infer === 1 ? "inference" : "inferences"} beyond your notes</span>
          </div>
        )}
        {gk > 0 && (
          <div className="cd-factor gk">
            <span className="cd-glyph">gk</span><span><b>{gk}</b> general-knowledge {gk === 1 ? "claim" : "claims"} <i>(not in your notes)</i></span>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Nav tree (recursive: file folders → nested NavNodes) ----------
// `files` carry a nested `nav` tree of NavNodes:
//   { id, title, cloNum, label, level, sectionId?, children[] }
// A node with children > 0 is a FOLDER (collapsible chevron); a node with a
// sectionId is CLICKABLE (jumps to that section); a node can be BOTH. The file
// itself is the top-level folder. Collapse state lives in a Set of collapsed
// ids (files + nav nodes) lifted to the parent so "Collapse/Expand all" works.

// Count the clickable (section) leaves under a node — for the folder badge.
function countSections(node) {
  let n = node.sectionId ? 1 : 0;
  (node.children || []).forEach(c => { n += countSections(c); });
  return n;
}

// Does this node (or any descendant) match the query? Used to keep a parent
// folder visible when a descendant matches.
function navMatches(node, q, file) {
  if (!q) return true;
  const hay = ((node.title || "") + " " + (node.label || "") + " " +
    (file.name || "") + " W" + (file.week || "")).toLowerCase();
  if (hay.includes(q)) return true;
  return (node.children || []).some(c => navMatches(c, q, file));
}

// Collect every collapsible id (files + folder nodes) — for "Collapse all".
function collectFolderIds(files) {
  const ids = [];
  const walk = (node) => {
    if (node.children && node.children.length) {
      ids.push(node.id);
      node.children.forEach(walk);
    }
  };
  files.forEach(f => { ids.push(f.id); (f.nav || []).forEach(walk); });
  return ids;
}

// Icon + styling rank by DEPTH within the file's selected heading levels:
// the deepest selected level is the "chunk" (rank 0); each shallower level is a
// progressively bigger container. With [H1,H2,H3] → H3=chunk, H2=folder, H1=major.
// Styling follows rank (not leaf-vs-folder), so a bare top-level heading with no
// children still reads as a major topic — and is still clickable.
const RANK_ICON = ["section", "folder", "layers"]; // 0 = deepest/chunk → upward
function nodeRank(node, file) {
  const levels = file.splitLevels && file.splitLevels.length ? file.splitLevels : [node.level];
  const idx = levels.indexOf(node.level);
  return idx < 0 ? 0 : levels.length - 1 - idx;
}

function NavNodeRow({ node, depth, file, currentCloId, onSelectClo, collapsed, onToggle, q }) {
  const hasChildren = !!(node.children && node.children.length);
  const clickable = node.sectionId != null;
  const isCollapsed = collapsed.has(node.id) && !q; // search forces expand
  const open = !isCollapsed;
  const isActive = clickable && node.sectionId === currentCloId;
  // when searching, only render children that match (keeps the tree tight)
  const kids = (node.children || []).filter(c => navMatches(c, q, file));
  const rank = Math.min(nodeRank(node, file), 2);
  // A CLO badge OVERRIDES the depth-rank icon wherever a node is a CLO — at any
  // level (e.g. CLOs at H2 with H3 sub-topics still get the badge). Non-CLO
  // nodes keep their rank icon (major / topic / section).
  const isClo = node.cloNum != null;

  function activate(e) {
    if (clickable) onSelectClo(node.sectionId);
    else onToggle(node.id);
    e.stopPropagation();
  }

  return (
    <div className="nav-node" style={{ "--depth": depth }}>
      <div className={"nav-row rank-" + rank + (clickable ? " clickable" : "") + (isActive ? " active" : "") + (open ? " open" : "")}
        role={clickable ? "button" : undefined}
        onClick={activate}>
        {hasChildren
          ? <button className="nav-twisty" aria-label={open ? "Collapse" : "Expand"} aria-expanded={open}
              onClick={(e) => { e.stopPropagation(); onToggle(node.id); }}>
              <Icon name="chevron" className="chev" />
            </button>
          : <span className="nav-twisty placeholder" />}
        {isClo
          ? <span className="cno">C{node.cloNum}</span>
          : <Icon name={RANK_ICON[rank]} className={"nav-rank-ico r" + rank} />}
        <span className="nav-ttl">{node.title}</span>
        {hasChildren && <span className="nav-count">{countSections(node)}</span>}
      </div>
      {hasChildren && open && (
        <div className="nav-children">
          {kids.map(c => (
            <NavNodeRow key={c.id} node={c} depth={depth + 1} file={file}
              currentCloId={currentCloId} onSelectClo={onSelectClo}
              collapsed={collapsed} onToggle={onToggle} q={q} />
          ))}
        </div>
      )}
    </div>
  );
}

export function NavTree({ files, currentCloId, onSelectClo, query, collapsed, onToggle }) {
  const q = (query || "").trim().toLowerCase();
  const filtered = q ? files.filter(f => (f.nav || []).some(n => navMatches(n, q, f))) : files;

  if (files.length === 0) {
    return <div className="nav-empty">No notes yet. Use <b>Import</b> to add a <b>.md</b> file.</div>;
  }
  if (q && filtered.length === 0) {
    return <div className="nav-empty">No notes match “{query}”. Try a CLO number like <b>17</b> or a topic like <b>binding</b>.</div>;
  }

  return (
    <div className="nav-scroll">
      {filtered.map(f => {
        const isCollapsed = collapsed.has(f.id) && !q;
        const open = !isCollapsed;
        const activeHere = f.clos.some(c => c.id === currentCloId);
        const roots = (f.nav || []).filter(n => navMatches(n, q, f));
        return (
          <div className="filegrp" key={f.id}>
            <button className={"file-head" + (open ? " open" : "") + (activeHere ? " active" : "")}
              onClick={() => onToggle(f.id)}>
              <Icon name="chevron" className="chev" />
              <Icon name="file" className="file-ico" />
              <span className="file-name">{f.name}</span>
              {f.week != null && <span className="file-wk">W{f.week}</span>}
              <span className="file-count">{f.clos.length}</span>
            </button>
            {open && (
              <div className="nav-tree-children">
                {roots.map(n => (
                  <NavNodeRow key={n.id} node={n} depth={1} file={f}
                    currentCloId={currentCloId} onSelectClo={onSelectClo}
                    collapsed={collapsed} onToggle={onToggle} q={q} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Helper exported for App's "Collapse all" / "Expand all" controls.
NavTree.allFolderIds = collectFolderIds;

// ---------- Toggle switch ----------
export function Switch({ checked, onChange, ariaLabel }) {
  return (
    <button type="button" className={"switch" + (checked ? " on" : "")} role="switch"
      aria-checked={checked} aria-label={ariaLabel || "toggle"}
      onClick={() => onChange(!checked)}>
      <span className="switch-thumb" />
    </button>
  );
}
