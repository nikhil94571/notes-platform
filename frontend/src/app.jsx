/* ============================================================
   APP — composes the three coexisting, resizable surfaces.
   Vault = list of FILES (from the backend); each file's sections
   are nav children. The backend at /api/* is the source of truth.
   ============================================================ */
import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Icon } from "./icons.jsx";
import { TooltipLayer, NavTree } from "./ui.jsx";
import { MarkdownStyleMenu } from "./styling.jsx";
import { NotesReader, ChatPanel, SourcePanel } from "./panels.jsx";
import { ImportModal } from "./vault.jsx";
import { getVault, ingest as ingestApi, removeFile as removeFileApi, health as healthApi } from "./api.js";
import { mapVault, mapVaultFile } from "./vmodel.js";

function useIsMobile() {
  const [m, setM] = useState(() => window.matchMedia("(max-width: 1080px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1080px)");
    const fn = (e) => setM(e.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);
  return m;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function Resizer({ onStart, onDrag, ariaLabel }) {
  function down(e) {
    e.preventDefault();
    const sx = e.clientX;
    onStart && onStart();
    document.body.classList.add("resizing");
    const move = (ev) => onDrag(ev.clientX - sx);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }
  return (
    <div className="resizer" onPointerDown={down} role="separator" aria-label={ariaLabel} tabIndex={-1}>
      <span className="resizer-line" />
    </div>
  );
}

export function App() {
  const isMobile = useIsMobile();

  // ---- vault (files) — loaded from the backend ----
  const [vault, setVault] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const filesById = useMemo(() => Object.fromEntries(vault.map(f => [f.id, f])), [vault]);
  const closIndex = useMemo(() => {
    const m = {};
    vault.forEach(f => f.clos.forEach(c => { m[c.id] = { clo: c, file: f }; }));
    return m;
  }, [vault]);
  const getClo = useCallback((id) => closIndex[id], [closIndex]);

  // ---- active position ----
  const [activeFileId, setActiveFileId] = useState(null);
  const [activeCloId, setActiveCloId] = useState(null);
  const [scrollTick, setScrollTick] = useState(0);
  const activeFile = filesById[activeFileId] || vault[0];

  // ---- provider health (safeguard badge in the Tutor header) ----
  const [providerInfo, setProviderInfo] = useState(null); // { provider, model } | null
  useEffect(() => {
    let alive = true;
    healthApi()
      .then(h => { if (alive) setProviderInfo({ provider: h.provider, model: h.model }); })
      .catch(() => { if (alive) setProviderInfo({ provider: "unknown", model: null }); });
    return () => { alive = false; };
  }, []);

  // load the vault on mount
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const files = await getVault();
        if (!alive) return;
        const mapped = mapVault(files);
        setVault(mapped);
        const first = mapped[0] && mapped[0].clos[0];
        if (first) { setActiveFileId(mapped[0].id); setActiveCloId(first.id); }
      } catch (e) {
        if (alive) setLoadError(e.message || "Could not reach the backend.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  // keep active selection valid as the vault changes
  useEffect(() => {
    if (vault.length === 0) return;
    if (!closIndex[activeCloId]) {
      const first = vault[0] && vault[0].clos[0];
      if (first) { setActiveFileId(vault[0].id); setActiveCloId(first.id); }
    }
  }, [vault]);

  // ---- panel visibility ----
  const [navOpen, setNavOpen] = useState(true);
  const [readerOpen, setReaderOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");

  const [sourceOpen, setSourceOpen] = useState(false);
  const [activeCite, setActiveCite] = useState(null);     // note cite for SourcePanel
  const [inferCite, setInferCite] = useState(null);       // ungrounded cite for SourcePanel
  const [selectedKey, setSelectedKey] = useState(null);   // which chip is selected

  const [vaultOpen, setVaultOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);

  // ---- nav collapse state (Set of collapsed file/folder ids) ----
  // Empty Set = everything expanded (default / current behaviour). Persist nothing.
  const [collapsedNav, setCollapsedNav] = useState(() => new Set());
  const toggleNavNode = useCallback((id) => {
    setCollapsedNav(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const collapseAllNav = useCallback(() => {
    setCollapsedNav(new Set(NavTree.allFolderIds(vault)));
  }, [vault]);
  const expandAllNav = useCallback(() => setCollapsedNav(new Set()), []);

  // markdown element colours (persisted)
  const [mdStyle, setMdStyle] = useState(() => {
    try { return JSON.parse(localStorage.getItem("uninotes_mdstyle")) || {}; } catch (e) { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem("uninotes_mdstyle", JSON.stringify(mdStyle)); } catch (e) {}
  }, [mdStyle]);
  function setMdColor(key, color) {
    setMdStyle(s => { const n = { ...s }; if (color) n[key] = color; else delete n[key]; return n; });
  }

  const [mobileTab, setMobileTab] = useState("reader");
  const [navDrawer, setNavDrawer] = useState(false);

  const [widths, setWidths] = useState({ nav: 256, chat: 410, source: 440 });
  const dragRef = useRef(0);

  // ---- actions ----
  function selectClo(cloId) {
    const e = closIndex[cloId];
    if (!e) return;
    setActiveFileId(e.file.id);
    setActiveCloId(cloId);
    setReaderOpen(true);
    setScrollTick(t => t + 1);
    if (isMobile) { setNavDrawer(false); setMobileTab("reader"); }
  }
  function onActiveClo(id) { setActiveCloId(id); }

  // Called from a chat citation chip. `desc` is:
  //   note: { kind:"note", citation, siblings:[Citation], key }
  //   ung:  { kind:"inference"|"gk", key }
  function openCite(desc, el) {
    setSelectedKey(desc.key);
    if (desc.kind !== "note") {
      setActiveCite(null);
      setInferCite({ kind: desc.kind });
      setSourceOpen(true);
      return;
    }
    // Multi-span nav: every citation on the SAME sentence pointing at the SAME
    // section becomes a navigable span — but the CLICKED one goes first so it's
    // the active (highlighted + centered) span, matching the popup exactly.
    const same = (desc.siblings || [desc.citation]).filter(c => c.sectionId === desc.citation.sectionId);
    const others = same.filter(c => !(c.startChar === desc.citation.startChar && c.endChar === desc.citation.endChar));
    const quotes = [desc.citation, ...others];
    setInferCite(null);
    setActiveCite({
      kind: "note",
      sectionId: desc.citation.sectionId,
      label: desc.citation.label,
      quotes,
    });
    setSourceOpen(true);
    if (!isMobile && window.innerWidth < 1380 && navOpen) setNavOpen(false);
  }
  function closeSource() { setSourceOpen(false); setActiveCite(null); setInferCite(null); setSelectedKey(null); }
  function openInReader(cloId) { selectClo(cloId); if (isMobile) setSourceOpen(false); }

  function toggleReader() { setReaderOpen(v => { const n = !v; if (!n && !chatOpen) setChatOpen(true); return n; }); }
  function toggleChat() { setChatOpen(v => { const n = !v; if (!n && !readerOpen) setReaderOpen(true); return n; }); }
  function collapseReader() { setReaderOpen(false); setChatOpen(true); }

  // ---- vault mutations (backend is source of truth) ----
  async function addToVault(inputs) {
    const returned = await ingestApi(inputs); // VaultFile[]
    const mapped = returned.map(mapVaultFile);
    setVault(v => {
      // replace any existing files with the same id, then append the rest
      const ids = new Set(mapped.map(f => f.id));
      const kept = v.filter(f => !ids.has(f.id));
      return [...kept, ...mapped];
    });
    const firstNew = mapped[0] && mapped[0].clos[0];
    if (firstNew) { setActiveFileId(mapped[0].id); setActiveCloId(firstNew.id); setReaderOpen(true); setScrollTick(t => t + 1); }
  }
  async function removeFromVault(fileId) {
    await removeFileApi(fileId);
    setVault(v => v.filter(f => f.id !== fileId));
  }

  // ---- layout ----
  const showReader = isMobile ? true : readerOpen;
  const showChat = isMobile ? true : chatOpen;
  const showSource = sourceOpen;
  const navCollapsed = isMobile ? !navDrawer : !navOpen;
  const readerIsFlex = showReader;

  const navStyle = !isMobile ? { flex: "0 0 " + widths.nav + "px", width: widths.nav } : undefined;
  const readerStyle = !isMobile ? { flex: "1 1 0", minWidth: 0 } : undefined;
  const chatStyle = !isMobile
    ? (readerIsFlex ? { flex: "0 0 " + widths.chat + "px", width: widths.chat } : { flex: "1 1 0", width: "auto", minWidth: 0 })
    : undefined;
  const sourceStyle = !isMobile ? { flex: "0 0 " + widths.source + "px", width: widths.source } : undefined;

  const mainStyle = isMobile
    ? { "--show-reader": mobileTab === "reader" ? "flex" : "none", "--show-chat": mobileTab === "chat" ? "flex" : "none" }
    : undefined;

  const showNavResizer = !isMobile && navOpen && (showReader || showChat);
  const showReaderChatResizer = !isMobile && showReader && showChat;
  const showSourceResizer = !isMobile && showSource && (showChat || showReader);

  const appVars = {};
  Object.keys(mdStyle).forEach(k => { if (mdStyle[k]) appVars["--md-" + k + "-color"] = mdStyle[k]; });

  return (
    <div className="app" style={appVars}>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">UN</div>
          <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.15 }}>
            <span className="brand-name">Uni&nbsp;Notes</span>
            <span className="brand-sub">Cited Study</span>
          </div>
        </div>

        {!isMobile && (
          <button className={"tbtn" + (navOpen ? " active" : "")} style={{ marginLeft: 6 }}
            onClick={() => setNavOpen(v => !v)} title="Toggle notes list">
            <Icon name="sidebar" /> Notes list
          </button>
        )}
        <button className="tbtn import-btn" onClick={() => setVaultOpen(true)} title="Import / manage your vault">
          <Icon name="upload" /> Import<span className="ib-count">{vault.length}</span>
        </button>

        <div className="topbar-spacer" />

        <div className="seg hide-mobile" role="group" aria-label="Visible panels">
          <button className={readerOpen ? "on" : ""} onClick={toggleReader} title="Toggle notes"><Icon name="book" /> Notes</button>
          <button className={chatOpen ? "on" : ""} onClick={toggleChat} title="Toggle tutor"><Icon name="chat" /> Tutor</button>
          <button className={showSource ? "on" : ""} onClick={() => (showSource ? closeSource() : setSourceOpen(true))} title="Toggle source"><Icon name="quote" /> Source</button>
        </div>
      </header>

      <div className="main" style={mainStyle}>
        <div className={"scrim" + (isMobile && navDrawer ? " show" : "")} onClick={() => setNavDrawer(false)} />

        {/* NAV RAIL */}
        <nav className={"panel nav" + (navCollapsed ? " collapsed" : "") + (isMobile && navDrawer ? " drawer-open" : "")}
          style={!isMobile && navOpen ? navStyle : undefined} aria-label="Notes navigation">
          <div className="nav-head">
            <span className="nav-head-title"><Icon name="folder" /> Vault</span>
            <div className="nav-bulk" role="group" aria-label="Expand or collapse all">
              <button className="nav-bulk-btn" onClick={collapseAllNav} title="Collapse every file and folder">Collapse all</button>
              <button className="nav-bulk-btn" onClick={expandAllNav} title="Expand every file and folder">Expand all</button>
            </div>
            <button className="nav-add" onClick={() => setVaultOpen(true)} title="Add notes"><Icon name="plus" /></button>
          </div>
          <div className="nav-search">
            <Icon name="search" className="si" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search notes or CLO…" aria-label="Search notes" />
          </div>
          <div className="panel-body">
            {loading
              ? <div className="nav-empty"><span className="spin" /> Loading your vault…</div>
              : loadError
                ? <div className="nav-empty">Couldn’t load your vault: {loadError}</div>
                : <NavTree files={vault} currentCloId={activeCloId} onSelectClo={selectClo} query={query}
                    collapsed={collapsedNav} onToggle={toggleNavNode} />}
          </div>
        </nav>
        {showNavResizer && (
          <Resizer ariaLabel="Resize notes list"
            onStart={() => { dragRef.current = widths.nav; }}
            onDrag={(dx) => setWidths(w => ({ ...w, nav: clamp(dragRef.current + dx, 190, 420) }))} />
        )}

        {/* NOTES READER */}
        {showReader && (
          <NotesReader file={activeFile} activeCloId={activeCloId} scrollTick={scrollTick} onActiveClo={onActiveClo}
            editing={editing} onToggleEdit={() => setEditing(v => !v)}
            navOpen={navOpen} onToggleNav={() => (isMobile ? setNavDrawer(true) : setNavOpen(true))}
            isMobile={isMobile} onCollapse={collapseReader} onOpenStyle={() => setStyleOpen(true)} style={readerStyle} />
        )}
        {showReaderChatResizer && (
          <Resizer ariaLabel="Resize tutor panel"
            onStart={() => { dragRef.current = widths.chat; }}
            onDrag={(dx) => setWidths(w => ({ ...w, chat: clamp(dragRef.current - dx, 330, 640) }))} />
        )}

        {/* CHAT */}
        {showChat && (
          <ChatPanel onOpenCite={openCite} selectedKey={selectedKey} providerInfo={providerInfo}
            onClose={toggleChat} hasSource={showSource && !isMobile} style={chatStyle} />
        )}
        {showSourceResizer && (
          <Resizer ariaLabel="Resize source panel"
            onStart={() => { dragRef.current = widths.source; }}
            onDrag={(dx) => setWidths(w => ({ ...w, source: clamp(dragRef.current - dx, 330, 680) }))} />
        )}

        {/* SOURCE */}
        {showSource && (
          <SourcePanel cite={activeCite} inferCite={inferCite}
            getClo={getClo} onClose={closeSource} onOpenInReader={openInReader}
            mobileSheet={isMobile} style={sourceStyle} />
        )}
      </div>

      {isMobile && (
        <nav className="mtabs">
          <button className={mobileTab === "reader" ? "on" : ""} onClick={() => setMobileTab("reader")}><Icon name="book" /> Notes</button>
          <button className={mobileTab === "chat" ? "on" : ""} onClick={() => setMobileTab("chat")}><Icon name="chat" /> Tutor</button>
        </nav>
      )}

      {vaultOpen && (
        <ImportModal vault={vault} onClose={() => setVaultOpen(false)} onAdd={addToVault} onRemove={removeFromVault} />
      )}

      {styleOpen && (
        <MarkdownStyleMenu value={mdStyle} onSet={setMdColor} onResetAll={() => setMdStyle({})} onClose={() => setStyleOpen(false)} />
      )}

      <TooltipLayer />
    </div>
  );
}
