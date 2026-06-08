/* ============================================================
   VAULT — import / manage modal.
   Each .md FILE is a folder (user-named); sections inside are
   auto-extracted as children. Name required, Week optional.

   Split-detection / preview is done LOCALLY (md.jsx) for instant
   feedback + the H-level override buttons. On confirm we POST the
   raw content to /api/ingest and the backend's returned VaultFile[]
   becomes the source of truth (handled in App via onAdd).
   ============================================================ */
import React, { useState, useRef } from "react";
import { Icon } from "./icons.jsx";
import { detectSplitLevel, headingLevelsPresent, splitByLevel } from "./md.jsx";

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

// ---------------- Import / Manage Vault modal ----------------
// onAdd(inputs) — inputs: [{ name, week, level, content }] → App POSTs /api/ingest.
//                 returns a Promise; resolves when committed.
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
        const level = detectSplitLevel(text);
        const levels = headingLevelsPresent(text);
        const sections = splitByLevel(text, level).sections;
        parsed.push({
          tempId: nextStageId(),
          filename: f.name,
          name: deriveName(f.name, text),
          week: detectWeek(f.name, text),
          md: text,
          level, levels, sections,
        });
      } catch (e) { /* skip */ }
    }
    setStaged(s => [...s, ...parsed]);
    setBusy(false);
  }

  function setField(tempId, field, value) {
    setStaged(s => s.map(n => n.tempId === tempId ? { ...n, [field]: value } : n));
  }

  function setLevel(tempId, lvl) {
    setStaged(s => s.map(n => n.tempId === tempId ? { ...n, level: lvl, sections: splitByLevel(n.md, lvl).sections } : n));
  }

  const canAdd = !committing && staged.length > 0 && staged.every(s => (s.name || "").trim().length > 0);

  async function confirmAdd() {
    if (!canAdd) return;
    setError(null);
    setCommitting(true);
    const inputs = staged.map(s => ({
      name: s.name.trim(),
      week: s.week === "" || s.week == null ? null : parseInt(s.week, 10),
      level: s.level,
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
                  <span className="vfg-count">{f.clos.length} section{f.clos.length === 1 ? "" : "s"}{f.splitLevel != null ? " · H" + f.splitLevel : ""}</span>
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
            <div className="dz-sub">Drag &amp; drop a <b>.md</b> file here, or click to browse. Sections are split out by heading — you can adjust the level after.</div>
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
                      Detected <b>{n.sections.length || 1}</b> {(n.sections.length || 1) === 1 ? "section" : "sections"}
                      {n.level != null ? <>, split at <b>H{n.level}</b></> : <>, no headings found</>}
                    </span>
                    {n.levels.length > 0 && (
                      <div className="sc-levels">
                        <span className="scl-label">Split by</span>
                        {n.levels.map(l => (
                          <button key={l} className={"scl-btn" + (n.level === l ? " on" : "")}
                            onClick={() => setLevel(n.tempId, l)} title={"Split at heading level " + l}>H{l}</button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="sc-clolist">
                    {(n.sections.length ? n.sections : [{ cloNum: null, title: "Whole file" }]).map((c, i) => (
                      <span className="sc-clochip" key={i}>{c.cloNum != null ? "CLO " + c.cloNum + " · " : ""}{c.title}</span>
                    ))}
                  </div>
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
