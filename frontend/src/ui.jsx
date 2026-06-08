/* ============================================================
   UI — icons, chips, confidence, tooltip, nav, toggle
   ============================================================ */
import React, { useState, useEffect, useRef, useLayoutEffect } from "react";
import { Icon } from "./icons.jsx";
import { ungroundedExplainer } from "./data.jsx";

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
          ? <><Icon name="quote" /> {c.label} · cited source</>
          : <span className="tip-kind">{kindLabel}</span>}
      </div>
      <div className="tip-text">{c.preview}</div>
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
    : { kind: cite.kind, label: shortLabel, preview: ungroundedExplainer(cite.kind) };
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
  return { grounded, infer, gk, total: Math.max(claimCount, 1) };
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
  const { grounded, infer, gk, total } = confCounts(sentences);
  const cls = level === "high" ? "high" : level === "medium" ? "med" : "low";
  return (
    <div className={"conf-detail " + cls}>
      <div className="cd-bar"><span style={{ width: Math.round((grounded / total) * 100) + "%" }} /></div>
      <p className="cd-reason">{reason}</p>
      <div className="cd-factors">
        <div className="cd-factor ok">
          <Icon name="check" /><span><b>{grounded} of {total}</b> claims grounded in your notes</span>
        </div>
        {infer > 0 && (
          <div className="cd-factor inf">
            <span className="cd-glyph">in</span><span><b>{infer}</b> draws on outside reasoning <i>(inference beyond your notes)</i></span>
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

// ---------- Nav tree (file folders → CLO children) ----------
export function NavTree({ files, currentCloId, onSelectClo, query }) {
  const [open, setOpen] = useState({});
  useEffect(() => {
    setOpen(prev => {
      const next = { ...prev };
      files.forEach(f => { if (!(f.id in next)) next[f.id] = true; });
      return next;
    });
  }, [files.length]);

  const q = (query || "").trim().toLowerCase();
  const filtered = files.map(f => {
    const clos = f.clos.filter(c => {
      if (!q) return true;
      return ((c.title || "") + " " + (c.clo || "") + " " + (f.name || "") + " W" + (f.week || "")).toLowerCase().includes(q);
    });
    return { ...f, clos };
  }).filter(f => f.clos.length > 0);

  if (files.length === 0) {
    return <div className="nav-empty">No notes yet. Use <b>Import</b> to add a <b>.md</b> file.</div>;
  }
  if (q && filtered.length === 0) {
    return <div className="nav-empty">No notes match “{query}”. Try a CLO number like <b>17</b> or a topic like <b>binding</b>.</div>;
  }

  return (
    <div className="nav-scroll">
      {filtered.map(f => {
        const isOpen = open[f.id] || !!q;
        const activeHere = f.clos.some(c => c.id === currentCloId);
        return (
          <div className="filegrp" key={f.id}>
            <button className={"file-head" + (isOpen ? " open" : "") + (activeHere ? " active" : "")}
              onClick={() => setOpen(s => ({ ...s, [f.id]: !s[f.id] }))}>
              <Icon name="chevron" className="chev" />
              <Icon name="file" className="file-ico" />
              <span className="file-name">{f.name}</span>
              {f.week != null && <span className="file-wk">W{f.week}</span>}
              <span className="file-count">{f.clos.length}</span>
            </button>
            {isOpen && (
              <div className="clo-list">
                {f.clos.map(c => (
                  <button key={c.id} className={"clo" + (c.id === currentCloId ? " active" : "")}
                    onClick={() => onSelectClo(c.id)}>
                    <span className="cno">{c.label || (c.clo ? c.clo.replace("CLO ", "C") : "C?")}</span>
                    <span className="ctitle">{c.title}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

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
