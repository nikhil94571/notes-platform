/* ============================================================
   VAULT — import / manage modal.
   Each .md FILE is a folder (user-named); sections inside are
   auto-extracted as children. Name required, Week optional.

   Split detection seeds LOCALLY (md.jsx) for an instant default, but
   the staging preview is authoritative from the backend: as the user
   toggles which heading levels to split at (a MULTI-select of the
   levels present), we POST /api/preview { content, levels } and render
   the returned nested `tree` + sectionCount. The DEEPEST selected level
   is the clickable/citable chunk; shallower levels become folders.

   On confirm we POST { name, week, levels, content } to /api/ingest and
   the backend's returned VaultFile[] (with its nested nav) becomes the
   source of truth (handled in App via onAdd).
   ============================================================ */
import React, { useState, useRef, useEffect } from "react";
import { Icon } from "./icons.jsx";
import { detectSplitLevel, headingLevelsPresent } from "./md.jsx";
import { preview as previewApi } from "./api.js";

let _fuid = 0;
function nextStageId() { return "stg" + (++_fuid); }

function detectWeek(filename, md) {
  const m = filename.match(/\bW(?:eek)?[ _-]?(\d+)/i) || (md || "").match(/Week\s*(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}
function deriveName(filename, md) {
  // a non-CLO H1 at the top of the file wins; else the cleaned filename
  const h1 = (md || "").match(/^\s*#\s+(.+?)\s*#*\s*$/m);
  if (h1 && !/^\s*CLO\s*\d+/i.test(h1[1])) return h1[1].trim();
  const base = filename.replace(/\.(md|markdown|txt)$/i, "").replace(/[_-]+/g, " ").trim();
  return base.replace(/^\s*W(?:eek)?\s*\d+\s*[·:\-–]?\s*/i, "").replace(/^\s*CLO\s*\d+\s*[:\-–]?\s*/i, "").trim() || base || "Untitled note";
}

// Recursive preview of a SplitPreview nav tree node. A node with children is a
// folder; a node with a sectionId is a clickable/citable leaf; it can be both.
function StagePreviewNode({ node, depth }) {
  const hasChildren = !!(node.children && node.children.length);
  const isLeaf = node.sectionId != null;
  return (
    <div className="sct-node" style={{ "--d": depth }}>
      <div className={"sct-row" + (isLeaf ? " leaf" : "") + (hasChildren ? " folder" : "")}>
        {hasChildren ? <Icon name="folder" className="sct-ico" /> : <Icon name="quote" className="sct-ico" />}
        <span className="sct-ttl">{node.title}</span>
        <span className="sct-tag">{hasChildren ? "folder" : "section"}</span>
      </div>
      {hasChildren && (
        <div className="sct-children">
          {node.children.map(c => <StagePreviewNode key={c.id} node={c} depth={depth + 1} />)}
        </div>
      )}
    </div>
  );
}

// ---------------- Import / Manage Vault modal ----------------
// onAdd(inputs) — inputs: [{ name, week, levels:number[], content }] → App POSTs
//                 /api/ingest. Returns a Promise; resolves when committed.
export function ImportModal({ vault, onClose, onAdd, onRemove }) {
  const [staged, setStaged] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState(null);
  const [removingId, setRemovingId] = useState(null);
  const fileRef = useRef(null);

  async function readFiles(fileList) {
    const files = [...fileList].filter(f => /\.(md|markdown|txt)$/i.test(f.name));
    if (!files.length) return;
    setBusy(true);
    const parsed = [];
    for (const f of files) {
      try {
        const text = await f.text();
        const detected = detectSplitLevel(text);          // auto default level
        const levelsPresent = headingLevelsPresent(text); // all H-levels in the doc
        parsed.push({
          tempId: nextStageId(),
          filename: f.name,
          name: deriveName(f.name, text),
          week: detectWeek(f.name, text),
          md: text,
          detected,
          levelsPresent,
          // sensible default selection = [detectedLevel]
          selected: detected != null ? [detected] : [],
          preview: null,          // SplitPreview from /api/preview
          previewing: false,
        });
      } catch (e) { /* skip */ }
    }
    setStaged(s => [...s, ...parsed]);
    setBusy(false);
  }

  function setField(tempId, field, value) {
    setStaged(s => s.map(n => n.tempId === tempId ? { ...n, [field]: value } : n));
  }

  // Toggle one heading level in/out of a file's split selection. Keep at least
  // one level selected when any are present (so there's always a citable chunk).
  function toggleLevel(tempId, lvl) {
    setStaged(s => s.map(n => {
      if (n.tempId !== tempId) return n;
      const has = n.selected.includes(lvl);
      let next = has ? n.selected.filter(x => x !== lvl) : [...n.selected, lvl];
      if (next.length === 0) next = [lvl]; // never empty if levels exist
      next.sort((a, b) => a - b);
      return { ...n, selected: next };
    }));
  }

  // As any staged file's selection changes, fetch the authoritative nested
  // preview from the backend (debounced per file via a stale-guard).
  useEffect(() => {
    let cancelled = false;
    staged.forEach(n => {
      const key = n.selected.join(",");
      if (n.previewKey === key && (n.preview || n.previewing)) return; // already current
      // mark in-flight
      setStaged(s => s.map(x => x.tempId === n.tempId ? { ...x, previewing: true, previewKey: key } : x));
      previewApi(n.md, n.selected)
        .then(pv => {
          if (cancelled) return;
          setStaged(s => s.map(x => (x.tempId === n.tempId && x.previewKey === key)
            ? { ...x, preview: pv, previewing: false } : x));
        })
        .catch(() => {
          if (cancelled) return;
          setStaged(s => s.map(x => (x.tempId === n.tempId && x.previewKey === key)
            ? { ...x, preview: null, previewing: false } : x));
        });
    });
    return () => { cancelled = true; };
  }, [staged.map(n => n.tempId + ":" + n.selected.join(",")).join("|")]);

  const canAdd = !committing && staged.length > 0 && staged.every(s => (s.name || "").trim().length > 0);

  async function confirmAdd() {
    if (!canAdd) return;
    setError(null);
    setCommitting(true);
    const inputs = staged.map(s => ({
      name: s.name.trim(),
      week: s.week === "" || s.week == null ? null : parseInt(s.week, 10),
      levels: s.selected,
      content: s.md,
    }));
    try {
      await onAdd(inputs);
      setStaged([]);
    } catch (e) {
      setError(e.message || "Import failed.");
    } finally {
      setCommitting(false);
    }
  }

  async function handleRemove(fileId) {
    setError(null);
    setRemovingId(fileId);
    try {
      await onRemove(fileId);
    } catch (e) {
      setError(e.message || "Remove failed.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-label="Your vault" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-title">Your vault</div>
            <div className="modal-sub">{vault.length} note file{vault.length === 1 ? "" : "s"} · each <b>.md</b> file is a folder; sections are split out by heading</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>

        <div className="modal-body">
          {error && (
            <div className="vault-empty-note" style={{ color: "var(--bad, #B0593F)" }}>{error}</div>
          )}
          {/* current vault */}
          <div className="vault-list">
            {vault.length === 0 && (
              <div className="vault-empty-note">Your vault is empty. Drop a <b>.md</b> file below to get started.</div>
            )}
            {vault.map(f => (
              <div className="vault-file-grp" key={f.id} style={removingId === f.id ? { opacity: 0.5 } : undefined}>
                <div className="vfg-head">
                  <Icon name="file" className="vfg-ico" />
                  <span className="vfg-name">{f.name}</span>
                  {f.week != null && <span className="vfg-wk">Week {f.week}</span>}
                  <span className="vfg-count">{f.clos.length} section{f.clos.length === 1 ? "" : "s"}{f.splitLevels && f.splitLevels.length ? " · " + f.splitLevels.map(l => "H" + l).join("+") : (f.splitLevel != null ? " · H" + f.splitLevel : "")}</span>
                  <button className="vf-remove" title="Remove file from vault" disabled={removingId === f.id}
                    onClick={() => handleRemove(f.id)} aria-label={"Remove " + f.name}>
                    <Icon name="close" />
                  </button>
                </div>
                <div className="vfg-clos">
                  {f.clos.map(c => (
                    <span className="vfg-clo" key={c.id}>
                      <span className="vfg-clo-no">{c.label || (c.clo ? c.clo.replace("CLO ", "C") : "C?")}</span>
                      {c.title}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* dropzone */}
          <div
            className={"dropzone" + (dragOver ? " over" : "")}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); readFiles(e.dataTransfer.files); }}
            onClick={() => fileRef.current && fileRef.current.click()}
          >
            <input ref={fileRef} type="file" accept=".md,.markdown,.txt" multiple style={{ display: "none" }}
              onChange={(e) => { readFiles(e.target.files); e.target.value = ""; }} />
            <Icon name="upload" className="dz-ico" />
            <div className="dz-title">{busy ? "Reading files…" : "Add a markdown file"}</div>
            <div className="dz-sub">Drag &amp; drop a <b>.md</b> file here, or click to browse. Sections are split out by heading — pick which levels to split at after.</div>
          </div>

          {/* staged files awaiting name + confirm */}
          {staged.length > 0 && (
            <div className="staged">
              <div className="staged-head">Name {staged.length === 1 ? "this file" : "these files"} — the name becomes the folder. Week is optional.</div>
              {staged.map(n => (
                <div className="staged-card" key={n.tempId}>
                  <div className="sc-row1">
                    <Icon name="file" className="sc-fico" />
                    <span className="sc-fname" title={n.filename}>{n.filename}</span>
                    <button className="sr-drop" title="Discard" onClick={() => setStaged(s => s.filter(x => x.tempId !== n.tempId))}><Icon name="close" /></button>
                  </div>
                  <div className="sc-row2">
                    <label className="field name-field">
                      <span className="field-label">Name <i>*</i></span>
                      <input type="text" value={n.name} placeholder="e.g. Modular Vision"
                        className={(n.name || "").trim() ? "" : "invalid"}
                        onChange={(e) => setField(n.tempId, "name", e.target.value)} />
                    </label>
                    <label className="field week-field">
                      <span className="field-label">Week</span>
                      <input type="number" min="1" value={n.week == null ? "" : n.week} placeholder="—"
                        onChange={(e) => setField(n.tempId, "week", e.target.value)} />
                    </label>
                  </div>
                  <div className="sc-split">
                    <span className="sc-split-text">
                      {n.previewing
                        ? <><span className="spin" /> Previewing split…</>
                        : n.preview
                          ? <>Will create <b>{n.preview.sectionCount}</b> {n.preview.sectionCount === 1 ? "section" : "sections"}
                              {n.selected.length ? <>, split at <b>{n.selected.map(l => "H" + l).join(" + ")}</b></> : <>, no headings found</>}</>
                          : n.levelsPresent.length === 0 ? <>No headings found — the whole file becomes one section.</> : <>Choose split levels below.</>}
                    </span>
                    {n.levelsPresent.length > 0 && (
                      <div className="sc-levels">
                        <span className="scl-label">Split levels</span>
                        {n.levelsPresent.map(l => {
                          const on = n.selected.includes(l);
                          const deepest = on && l === Math.max(...n.selected);
                          return (
                            <button key={l} className={"scl-chip" + (on ? " on" : "") + (deepest ? " deepest" : "")}
                              onClick={() => toggleLevel(n.tempId, l)}
                              title={on ? "Splitting at heading level " + l : "Include heading level " + l}>
                              <span className="scl-box">{on ? <Icon name="check" /> : null}</span>H{l}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {n.levelsPresent.length > 0 && (
                    <div className="sc-split-hint">
                      The <b>deepest</b> selected level (<b>H{n.selected.length ? Math.max(...n.selected) : "?"}</b>) is the clickable, citable chunk; shallower levels become folders.
                    </div>
                  )}
                  {n.preview && n.preview.tree && n.preview.tree.length > 0 && (
                    <div className="sc-tree" role="tree" aria-label="Split preview">
                      {n.preview.tree.map(node => <StagePreviewNode key={node.id} node={node} depth={0} />)}
                    </div>
                  )}
                </div>
              ))}
              <button className="btn-primary" disabled={!canAdd} onClick={confirmAdd}>
                {committing
                  ? <><span className="spin" /> Importing…</>
                  : <><Icon name="check" /> Add {staged.length} file{staged.length === 1 ? "" : "s"} to vault</>}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
