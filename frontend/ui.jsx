/* ============================================================
   UI — icons, inline markdown, chips, confidence, tooltip, nav
   ============================================================ */
const { useState, useEffect, useRef, useCallback, useLayoutEffect } = React;

// ---------- Icons ----------
function Icon({ name, className }) {
  const p = {
    search:  <><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></>,
    chevron: <path d="m9 6 6 6-6 6"/>,
    book:    <><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H19v15H6a2 2 0 0 0-2 2z"/><path d="M19 19a2 2 0 0 1-2 2H6"/></>,
    chat:    <path d="M4 5h16v11H9l-4 3v-3H4z"/>,
    layers:  <><path d="m12 3 8 4.5-8 4.5-8-4.5z"/><path d="m4 12 8 4.5 8-4.5"/><path d="m4 16.5 8 4.5 8-4.5"/></>,
    edit:    <><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m14 6 4 4"/></>,
    send:    <path d="M5 12 19 5l-4 14-3.5-5.5L18 7"/>,
    close:   <><path d="m6 6 12 12"/><path d="m18 6-12 12"/></>,
    check:   <path d="m5 12 4.5 4.5L19 7"/>,
    menu:    <><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></>,
    quote:   <><path d="M9 7H5v6h4l-1.5 4M19 7h-4v6h4l-1.5 4"/></>,
    up:      <path d="m6 14 6-6 6 6"/>,
    down:    <path d="m6 10 6 6 6-6"/>,
    pin:     <><path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z"/><circle cx="12" cy="10" r="2.5"/></>,
    sidebar: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></>,
    panelClose: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="m15 9-2 3 2 3"/></>,
    eye:     <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="2.5"/></>,
    upload:  <><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></>,
    plus:    <><path d="M12 5v14"/><path d="M5 12h14"/></>,
    folder:  <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></>,
    file:    <><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/></>,
    type:    <><path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M9 19h6"/></>,
    arrowDown: <path d="M12 5v14m0 0 5-5m-5 5-5-5"/>,
    grip:    <><circle cx="9" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="18" r="1"/></>,
  }[name];
  return (
    <svg className={"ico " + (className || "")} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {p}
    </svg>
  );
}

// ---------- inline markdown lives in md.jsx (renderInline) ----------

// ---------- Tooltip layer ----------
function TooltipLayer() {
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
function showTip(cite, el) {
  const r = el.getBoundingClientRect();
  window.dispatchEvent(new CustomEvent("uitip:show", { detail: { cite, rect: { left: r.left, top: r.top, width: r.width, height: r.height } } }));
}
function hideTip() { window.dispatchEvent(new CustomEvent("uitip:hide")); }

// ---------- Citation chip ----------
function Chip({ citeId, selected, onOpen }) {
  const c = CITES[citeId];
  if (!c) return null;
  const cls = c.kind === "note" ? "note" : c.kind === "inference" ? "infer" : "gk";
  const label = c.kind === "note" ? c.label : "[" + c.label + "]";
  return (
    <button
      className={"chip " + cls + (selected ? " sel" : "")}
      onMouseEnter={(e) => showTip(c, e.currentTarget)}
      onMouseLeave={hideTip}
      onFocus={(e) => showTip(c, e.currentTarget)}
      onBlur={hideTip}
      onClick={(e) => { hideTip(); onOpen && onOpen(c, e.currentTarget); }}
      aria-label={c.kind === "note" ? ("Citation " + c.label) : (c.kind + " marker")}
    >{label}</button>
  );
}

// ---------- Confidence (expandable) ----------
function confCounts(answer) {
  let grounded = 0, infer = 0, gk = 0;
  answer.forEach(s => {
    if (s.chips.some(c => CITES[c] && CITES[c].kind === "note")) grounded++;
    s.chips.forEach(c => {
      const k = CITES[c] && CITES[c].kind;
      if (k === "inference") infer++;
      if (k === "gk") gk++;
    });
  });
  return { grounded, infer, gk, total: answer.length };
}
const CONF_LABEL = { high: "High", medium: "Medium", low: "Low" };

function ConfidenceBadge({ level, open, onToggle }) {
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

function ConfidenceDetail({ level, reason, answer }) {
  const { grounded, infer, gk, total } = confCounts(answer);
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
function NavTree({ files, currentCloId, onSelectClo, query }) {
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
function Switch({ checked, onChange, ariaLabel }) {
  return (
    <button type="button" className={"switch" + (checked ? " on" : "")} role="switch"
      aria-checked={checked} aria-label={ariaLabel || "toggle"}
      onClick={() => onChange(!checked)}>
      <span className="switch-thumb" />
    </button>
  );
}

Object.assign(window, { Icon, TooltipLayer, showTip, hideTip, Chip, ConfidenceBadge, ConfidenceDetail, confCounts, NavTree, Switch });
