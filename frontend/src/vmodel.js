/* ============================================================
   VMODEL — map a backend VaultFile (types.ts) into the client
   view-model the existing renderer (NavTree, NotesReader,
   SourcePanel) expects.

   Backend VaultFile { id, name, week, splitLevels, splitLevel, preMd,
                       sections[], nav[] }
   Backend Section   { id, fileId, cloNum, label, title, level, md }
   Backend NavNode   { id, title, cloNum, label, level, sectionId?, children[] }

   Client file { id, name, week, splitLevels, splitLevel, preBlocks,
                 clos[], nav[] }
   Client clo  { id, cloNum, clo, label, title, level, md, blocks }
                 (md kept around — SourcePanel highlights into it)

   The nested `nav` tree is carried through verbatim (the recursive
   NavTree renders it; leaves carry a sectionId that maps 1:1 to a
   clo.id, so existing select-section + scroll logic keeps working).
   ============================================================ */
import { parseBlocks } from "./md.jsx";

export function mapVaultFile(vf) {
  const clos = (vf.sections || []).map((s) => ({
    id: s.id,
    cloNum: s.cloNum,
    clo: s.cloNum != null ? "CLO " + s.cloNum : null,
    label: s.label || (s.cloNum != null ? "C" + s.cloNum : "C?"),
    title: s.title || (s.cloNum != null ? "CLO " + s.cloNum : vf.name),
    level: typeof s.level === "number" ? s.level : 1,
    md: s.md || "",
    blocks: parseBlocks(s.md || ""),
  }));
  const splitLevels = vf.splitLevels || (vf.splitLevel != null ? [vf.splitLevel] : []);
  // If the file has no sections, surface the preMd as a single section so
  // the reader still has something to show (mirrors the old buildFile path).
  if (clos.length === 0) {
    const only = {
      id: vf.id + "-c0",
      cloNum: null,
      clo: null,
      label: "C1",
      title: vf.name,
      level: 1,
      md: vf.preMd || "",
      blocks: parseBlocks(vf.preMd || ""),
    };
    return {
      id: vf.id, name: vf.name, week: vf.week,
      splitLevels, splitLevel: vf.splitLevel ?? null,
      preBlocks: [], clos: [only],
      nav: vf.nav && vf.nav.length ? vf.nav
        : [{ id: vf.id + "-n0", title: vf.name, cloNum: null, label: vf.name, level: 1, sectionId: only.id, children: [] }],
    };
  }
  return {
    id: vf.id,
    name: vf.name,
    week: vf.week,
    splitLevels,
    splitLevel: vf.splitLevel ?? (splitLevels.length ? splitLevels[0] : null),
    preBlocks: vf.preMd ? parseBlocks(vf.preMd) : [],
    clos,
    // Nested navigation tree (NavNode[]). Fall back to a flat list built from
    // sections for older backends that don't return `nav`.
    nav: vf.nav && vf.nav.length
      ? vf.nav
      : clos.map((c) => ({
          id: c.id + "-n", title: c.title, cloNum: c.cloNum, label: c.label,
          level: c.level, sectionId: c.id, children: [],
        })),
  };
}

export function mapVault(files) {
  return (files || []).map(mapVaultFile);
}
