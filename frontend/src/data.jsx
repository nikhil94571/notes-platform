/* ============================================================
   DATA — the mocked vault / conversation that used to live here
   (SEED_FILES, SEED_THREAD, FOLLOWUP, FOLLOWUP_NOTES, CITES) has
   been removed: the backend at /api/* is now the source of truth.

   What remains is the small helper that turns an `ungrounded`
   classification ("inference" | "gk") — the only thing the backend
   sends for non-note claims — into the human-readable explainer the
   chip tooltip + SourcePanel show.
   ============================================================ */

export function ungroundedExplainer(kind) {
  if (kind === "inference") {
    return "Inference — this claim is reasoning that goes beyond what your notes state verbatim. Treat it as the tutor's reasoning, not a direct source.";
  }
  // "gk"
  return "General knowledge — widely accepted background that is not contained in your imported notes.";
}
