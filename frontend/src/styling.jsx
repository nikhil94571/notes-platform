/* ============================================================
   STYLING — per-element markdown colour menu
   Controlled by App (value = {h1:'#..', strong:'#..', ...}).
   Empty/absent key = use the theme default.
   ============================================================ */
import React from "react";
import { Icon } from "./icons.jsx";

const MD_STYLE_ROWS = [
  { key: "h1", label: "Heading 1", sample: "H1" },
  { key: "h2", label: "Heading 2", sample: "H2" },
  { key: "h3", label: "Heading 3", sample: "H3" },
  { key: "h4", label: "Heading 4", sample: "H4" },
  { key: "strong", label: "Bold", sample: "B" },
  { key: "em", label: "Italic", sample: "I" },
  { key: "link", label: "Links", sample: "Aa" },
  { key: "code", label: "Inline code", sample: "</>" },
];
export const MD_STYLE_DEFAULTS = {
  h1: "#1C1E1B", h2: "#1C1E1B", h3: "#1C1E1B", h4: "#1C1E1B",
  strong: "#1C1E1B", em: "#1C1E1B", link: "#234A3F", code: "#1C1E1B",
};
const MD_SWATCHES = ["", "#1C1E1B", "#356859", "#2563EB", "#B0593F", "#6D5BA6", "#B8863A", "#0E7C86"];

export function MarkdownStyleMenu({ value, onSet, onResetAll, onClose }) {
  const dirty = Object.keys(value || {}).length > 0;
  return (
    <>
      <div className="style-backdrop" onClick={onClose} />
      <div className="style-menu" role="dialog" aria-label="Markdown styles">
        <div className="sm-head">
          <div className="sm-title"><Icon name="type" /> Markdown styles</div>
          <button className="sm-reset" onClick={onResetAll} disabled={!dirty}>Reset all</button>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </div>
        <div className="sm-sub">Recolour each element. Changes preview live and are remembered on this device.</div>
        <div className="sm-rows">
          {MD_STYLE_ROWS.map(r => {
            const cur = (value && value[r.key]) || "";
            const eff = cur || MD_STYLE_DEFAULTS[r.key];
            const customActive = cur && MD_SWATCHES.indexOf(cur) === -1;
            return (
              <div className="sm-row" key={r.key}>
                <span className="sm-name">
                  <span className="sm-prev" style={{ color: eff, fontStyle: r.key === "em" ? "italic" : "normal", fontWeight: r.key === "strong" ? 800 : 600 }}>{r.sample}</span>
                  {r.label}
                </span>
                <div className="sm-sw">
                  {MD_SWATCHES.map((c, i) => (
                    <button key={i} title={c === "" ? "Default" : c}
                      className={"sm-chip" + (c === "" ? " def" : "") + (cur === c ? " sel" : "")}
                      style={c ? { background: c } : undefined}
                      onClick={() => onSet(r.key, c)} aria-label={c === "" ? "default colour" : c} />
                  ))}
                  <label className={"sm-chip custom" + (customActive ? " sel" : "")} title="Custom colour"
                    style={customActive ? { background: cur } : undefined}>
                    {!customActive && <Icon name="plus" />}
                    <input type="color" value={eff} onChange={(e) => onSet(r.key, e.target.value)} aria-label={r.label + " custom colour"} />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
