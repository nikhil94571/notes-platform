/* ============================================================
   VMODEL — map a backend VaultFile (types.ts) into the client
   view-model the existing renderer (NavTree, NotesReader,
   SourcePanel) expects.

   Backend VaultFile { id, name, week, splitLevel, preMd, sections[] }
   Backend Section   { id, fileId, cloNum, label, title, md }

   Client file { id, name, week, splitLevel, preBlocks, clos[] }
   Client clo  { id, cloNum, clo, label, title, md, blocks }
                 (md kept around — SourcePanel highlights into it)
   ============================================================ */
import { parseBlocks } from "./md.jsx";

export function mapVaultFile(vf) {
  const clos = (vf.sections || []).map((s) => ({
    id: s.id,
    cloNum: s.cloNum,
    clo: s.cloNum != null ? "CLO " + s.cloNum : null,
    label: s.label || (s.cloNum != null ? "C" + s.cloNum : "C?"),
    title: s.title || (s.cloNum != null ? "CLO " + s.cloNum : vf.name),
    md: s.md || "",
    blocks: parseBlocks(s.md || ""),
  }));
  // If the file has no sections, surface the preMd as a single section so
  // the reader still has something to show (mirrors the old buildFile path).
  if (clos.length === 0) {
    clos.push({
      id: vf.id + "-c0",
      cloNum: null,
      clo: null,
      label: "C1",
      title: vf.name,
      md: vf.preMd || "",
      blocks: parseBlocks(vf.preMd || ""),
    });
    return { id: vf.id, name: vf.name, week: vf.week, splitLevel: vf.splitLevel, preBlocks: [], clos };
  }
  return {
    id: vf.id,
    name: vf.name,
    week: vf.week,
    splitLevel: vf.splitLevel,
    preBlocks: vf.preMd ? parseBlocks(vf.preMd) : [],
    clos,
  };
}

export function mapVault(files) {
  return (files || []).map(mapVaultFile);
}
