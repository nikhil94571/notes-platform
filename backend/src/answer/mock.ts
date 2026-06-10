/* ============================================================
   MOCK PROVIDER — deterministic, no API key, no network.
   Powers tests + offline dev. Builds real char-offset citations
   by locating each emitted sentence inside its section md.
   ============================================================ */

import type {
  AnswerProvider,
  AnswerRequest,
  AnswerResult,
  AnswerSentence,
  Citation,
  RetrievedSection,
} from "../types.js";

/** Display label for a retrieved section: "W{week}·C{cloNum}" when both
 *  exist, else the section's own label. Shared with the real provider. */
export function sectionLabel(r: RetrievedSection): string {
  const { file, section } = r;
  // Week prefix when present; CLO number when present, else the section's own
  // label (an index-based "C<n>" or its title). Either part may be missing:
  //   week + CLO -> "W4·C14"   CLO only -> "C14"
  //   week only  -> "W4·C3"    neither  -> "C3" (the section label)
  const wk = file.week !== null ? `W${file.week}` : "";
  const sec = section.cloNum !== null ? `C${section.cloNum}` : section.label;
  return wk && sec ? `${wk}·${sec}` : wk || sec;
}

/** Split a markdown body into sentences (on . ? !), keeping non-empty trims.
 *  Returns the verbatim sentence text (whitespace-trimmed) so it can be
 *  located back inside the original md via indexOf. */
function firstSentences(md: string, max: number): string[] {
  const out: string[] = [];
  // Split on sentence-ending punctuation; the punctuation is dropped, which is
  // fine — we only need a substring that exists verbatim in `md` for indexOf.
  for (const raw of md.split(/[.?!]/)) {
    const s = raw.trim();
    if (s.length > 0) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export class MockProvider implements AnswerProvider {
  readonly name = "mock";

  async answer(req: AnswerRequest): Promise<AnswerResult> {
    // Deterministic: take the top 2–3 retrieved sections in order.
    const top = req.retrieved.slice(0, 3);
    const sentences: AnswerSentence[] = [];
    const citedSectionIds = new Set<string>();

    for (const r of top) {
      const md = r.section.md;
      const label = sectionLabel(r);
      // 1–2 leading sentences from each section.
      for (const text of firstSentences(md, 2)) {
        const startChar = md.indexOf(text);
        if (startChar < 0) continue; // shouldn't happen — text came from md
        const endChar = startChar + text.length;
        const citation: Citation = {
          sectionId: r.section.id,
          fileId: r.section.fileId,
          label,
          citedText: md.slice(startChar, endChar),
          startChar,
          endChar,
        };
        citedSectionIds.add(r.section.id);
        // notesOnly behaves the same here — every sentence is grounded, so we
        // never add an ungrounded sentence in either mode.
        sentences.push({ text, citations: [citation] });
      }
    }

    return {
      mode: req.mode,
      sentences,
      confidence: "high", // every mock sentence carries a citation
      reason:
        sentences.length > 0
          ? "Every sentence is grounded in a retrieved note section."
          : "No sections were retrieved.",
      sources: citedSectionIds.size,
      retrieved: req.retrieved.map((r) => ({
        label: sectionLabel(r),
        title: r.section.title,
      })),
      // no usage block — mock makes no real API call
    };
  }
}
