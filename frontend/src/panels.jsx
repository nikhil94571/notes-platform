/* ============================================================
   PANELS — NotesReader (markdown viewer) · ChatPanel · SourcePanel
   ============================================================ */
import React, { useState, useEffect, useRef, useCallback, useLayoutEffect } from "react";
import { Icon } from "./icons.jsx";
import { Markdown, renderInline, parseBlocks } from "./md.jsx";
import { Chip, ConfidenceBadge, ConfidenceDetail, Switch } from "./ui.jsx";
import { ungroundedExplainer } from "./data.jsx";
import { chat as chatApi } from "./api.js";
import { useConversations, relativeTime } from "./conversations.js";

// Render the file's nav tree as the document: a heading for EVERY node (folders
// included) at its own heading level, plus the body for nodes that carry a
// section. This shows the file exactly as written — all H1/H2/H3 headings in
// order — not just the leaf chunks (which dropped folder headings when several
// levels were selected).
function ReaderNodes({ nodes, cloById, anchors }) {
  return nodes.map((n) => {
    const lvl = Math.min(6, Math.max(1, n.level || 1));
    const clo = n.sectionId ? cloById[n.sectionId] : null;
    const prefix = n.cloNum != null ? "CLO " + n.cloNum + ": " : "";
    return (
      <React.Fragment key={n.id}>
        <section className={"clo-section clo-lvl-" + lvl}
          data-screen-label={prefix + n.title}
          ref={(el) => { if (el && n.sectionId) anchors.current[n.sectionId] = el; }}>
          <h1 className={"md-h md-h" + lvl + " clo-title"}>{prefix}{n.title}</h1>
          {clo && <Markdown blocks={clo.blocks} />}
        </section>
        {n.children && n.children.length > 0 && (
          <ReaderNodes nodes={n.children} cloById={cloById} anchors={anchors} />
        )}
      </React.Fragment>
    );
  });
}

// ---------------- NotesReader (renders an entire FILE) ----------------
export function NotesReader({ file, activeCloId, scrollTick, onActiveClo, editing, onToggleEdit, onToggleNav, navOpen, isMobile, onCollapse, onOpenStyle, style }) {
  const bodyRef = useRef(null);
  const anchors = useRef({});
  const suppress = useRef(false);
  const clos = file ? file.clos : [];
  const active = clos.find(c => c.id === activeCloId) || clos[0];
  const cloById = {};
  clos.forEach(c => { cloById[c.id] = c; });
  const hasNav = !!(file && file.nav && file.nav.length);

  useLayoutEffect(() => {
    const c = bodyRef.current; if (!c) return;
    const el = anchors.current[activeCloId];
    if (el) {
      suppress.current = true;
      c.scrollTo({ top: Math.max(0, el.offsetTop - 8), behavior: "smooth" });
      const t = setTimeout(() => { suppress.current = false; }, 650);
      return () => clearTimeout(t);
    } else { c.scrollTop = 0; }
  }, [scrollTick]);

  function handleScroll() {
    if (suppress.current) return;
    const c = bodyRef.current; if (!c) return;
    const top = c.scrollTop + 90;
    let cur = clos[0] && clos[0].id;
    clos.forEach(cl => { const el = anchors.current[cl.id]; if (el && el.offsetTop <= top) cur = cl.id; });
    if (cur && cur !== activeCloId) onActiveClo(cur);
  }

  if (!file) return <section className="panel reader" style={style} aria-label="Notes viewer" />;

  return (
    <section className={"panel reader" + (editing ? " editing" : "")} style={style} aria-label="Notes viewer">
      <div className="reader-head">
        {(!navOpen || isMobile) && (
          <button className="icon-btn" onClick={onToggleNav} title="Show notes list" aria-label="Show notes list">
            <Icon name="menu" />
          </button>
        )}
        <div className="reader-crumb">
          <Icon name="file" className="rc-file" />
          <span className="ttl">{file.name}</span>
          {active && <span className="rc-clo">{active.clo || active.label}</span>}
          {file.week != null && <span className="wk">· Week {file.week}</span>}
        </div>
        <button className="tbtn" onClick={onOpenStyle} title="Markdown styles">
          <Icon name="type" /> <span className="tbtn-label">Style</span>
        </button>
        <button className={"tbtn" + (editing ? " active" : "")} onClick={onToggleEdit} title="Toggle edit mode">
          <Icon name="edit" /> <span className="tbtn-label">{editing ? "Done" : "Edit"}</span>
        </button>
        {!isMobile && (
          <button className="icon-btn" onClick={onCollapse} title="Hide notes (focus the tutor)" aria-label="Hide notes">
            <Icon name="panelClose" />
          </button>
        )}
      </div>
      {editing && (
        <div className="edit-banner"><span className="dot" /> Edit mode — click anywhere to revise. Changes are local to this prototype.</div>
      )}
      <div className="panel-body" ref={bodyRef} onScroll={handleScroll}>
        <article className="reader-body">
          <div className="prose md-prose" contentEditable={editing} suppressContentEditableWarning={true} spellCheck={false}>
            {file.preBlocks && file.preBlocks.length > 0 && (
              <div className="clo-section pre"><Markdown blocks={file.preBlocks} /></div>
            )}
            {hasNav
              ? <ReaderNodes nodes={file.nav} cloById={cloById} anchors={anchors} />
              : clos.map(clo => {
                  // section.level (heading level 1–6) sizes & indents the heading.
                  const lvl = Math.min(6, Math.max(1, clo.level || 1));
                  return (
                    <section className={"clo-section clo-lvl-" + lvl} key={clo.id}
                      data-screen-label={clo.clo || clo.title}
                      ref={(el) => { if (el) anchors.current[clo.id] = el; }}>
                      <h1 className={"md-h md-h" + lvl + " clo-title"}>{clo.clo ? clo.clo + ": " : ""}{clo.title}</h1>
                      <Markdown blocks={clo.blocks} />
                    </section>
                  );
                })}
            {clos.length > 1 && <div className="week-end">End of {file.name} · {clos.length} section{clos.length === 1 ? "" : "s"}</div>}
          </div>
        </article>
      </div>
    </section>
  );
}

// ---------------- ChatPanel ----------------
// A tutor message stores the AnswerResult sentences directly:
//   sentences: [{ text, citations:[Citation], ungrounded? }]
// Each sentence renders its text (inline md) + one chip per citation,
// or a single inference/gk chip when ungrounded.

// Small per-sentence verdict marker. Supported is kept very subtle; partial and
// unsupported are clearly visible. The reviewer's note is surfaced via title
// (tooltip) and aria-label.
const VERDICT_GLYPH = { supported: "✓", partial: "~", unsupported: "⚠" };
const VERDICT_WORD = { supported: "Supported", partial: "Partially supported", unsupported: "Unsupported" };
function VerdictMark({ verdict }) {
  if (!verdict) return null;
  const v = verdict.verdict;
  const title = VERDICT_WORD[v] + (verdict.note ? " — " + verdict.note : "");
  return (
    <span className={"verdict " + v} role="img" tabIndex={0}
      title={title} aria-label={"Review: " + title}>
      {VERDICT_GLYPH[v] || ""}
    </span>
  );
}

// The answer renders as real markdown BLOCKS (paragraphs + the occasional
// heading), not one inline run, so the model's paragraph breaks / italics show.
// Citation chips + verdict marks are slotted back inline at each sentence's
// citation point via an invisible marker token (U+241E … U+241E).
const SLOT_RE = /␞(\d+)␞/g;

function buildAnswerMd(sentences, count) {
  let md = "";
  for (let i = 0; i < count; i++) {
    const s = sentences[i] || {};
    const t = s.text || "";
    const core = t.replace(/\s+$/, "");
    const trail = t.slice(core.length);
    const marker = "␞" + i + "␞";
    // A pure inference/gk block (no citation) can span several sentences and even
    // a heading — everything until the next citation. The flagged claim is the
    // block's OPENING sentence, so put the chip right after it, not at the block's
    // tail (which would land it after a later paragraph's first sentence).
    const flaggedOnly = s.ungrounded && !(s.citations && s.citations.length);
    if (flaggedOnly) {
      const m = core.match(/[.!?](?=\s)/); // first sentence end inside the block
      if (m && m.index + 1 < core.length) {
        const cut = m.index + 1;
        md += core.slice(0, cut) + marker + core.slice(cut) + trail;
        continue;
      }
    }
    // Cited (or single-sentence) blocks: marker at the end, attached to the clause.
    md += core + marker + trail;
  }
  return md;
}

function renderInlineSlots(text, slotFor) {
  const out = [];
  let last = 0, m, k = 0;
  SLOT_RE.lastIndex = 0;
  while ((m = SLOT_RE.exec(text))) {
    if (m.index > last) out.push(<React.Fragment key={k++}>{renderInline(text.slice(last, m.index))}</React.Fragment>);
    out.push(<React.Fragment key={k++}>{slotFor(parseInt(m[1], 10))}</React.Fragment>);
    last = SLOT_RE.lastIndex;
  }
  if (last < text.length) out.push(<React.Fragment key={k++}>{renderInline(text.slice(last))}</React.Fragment>);
  return out;
}

function AnswerBlock({ b, slotFor }) {
  switch (b.type) {
    case "heading": {
      const lvl = Math.min(6, b.level);
      const Tag = "h" + lvl;
      return <Tag className={"a-h md-h md-h" + lvl}>{renderInlineSlots(b.text, slotFor)}</Tag>;
    }
    case "paragraph":
      return <p className="a-p">{renderInlineSlots(b.text, slotFor)}</p>;
    case "blockquote":
      return <blockquote className="md-quote">{(b.blocks || []).map((bb, i) => <AnswerBlock key={i} b={bb} slotFor={slotFor} />)}</blockquote>;
    case "list": {
      const Tag = b.ordered ? "ol" : "ul";
      return (
        <Tag className="md-list">
          {b.items.map((it, i) => (
            <li key={i}>{renderInlineSlots(it.text, slotFor)}{it.children && <AnswerBlock b={it.children} slotFor={slotFor} />}</li>
          ))}
        </Tag>
      );
    }
    default:
      return <Markdown blocks={[b]} />;
  }
}

function AnswerBody({ sentences, visibleCount, onOpenCite, selectedKey, streaming, verdictByIndex }) {
  function slotFor(i) {
    const s = sentences[i];
    if (!s) return null;
    const chips = [];
    if (s.citations && s.citations.length) {
      s.citations.forEach((c, j) => {
        const key = i + ":" + j;
        chips.push(
          <Chip key={key} cite={{ kind: "note", ...c }} selected={selectedKey === key}
            onOpen={(cite, el) => onOpenCite({ kind: "note", citation: c, siblings: s.citations, key }, el)} />
        );
      });
    }
    // A sentence can be cited AND make an inferential leap (e.g. applying a cited
    // concept to a novel case) — show the inference/gk marker alongside any chips.
    if (s.ungrounded) {
      const key = i + ":u";
      chips.push(
        <Chip key={key} cite={{ kind: s.ungrounded, explanation: s.explanation }} selected={selectedKey === key}
          onOpen={(cite, el) => onOpenCite({ kind: s.ungrounded, explanation: s.explanation, key }, el)} />
      );
    }
    const verdict = verdictByIndex ? verdictByIndex[i] : null;
    const isLast = i === visibleCount - 1;
    return (
      <>
        {chips}
        <VerdictMark verdict={verdict} />
        {streaming && isLast && <span className="stream-caret" />}
      </>
    );
  }
  const blocks = parseBlocks(buildAnswerMd(sentences, visibleCount));
  return (
    <div className="answer">
      {blocks.map((b, i) => <AnswerBlock key={i} b={b} slotFor={slotFor} />)}
    </div>
  );
}

function countNoteCitations(sentences) {
  return sentences.reduce((n, s) => n + ((s.citations && s.citations.length) || 0), 0);
}

// Map review.sentences[] (which carry an `index` into answer.sentences) into a
// lookup keyed by that index. Tolerates an undefined review.
function verdictMap(review) {
  if (!review || !Array.isArray(review.sentences)) return null;
  const m = {};
  review.sentences.forEach(v => { if (v && typeof v.index === "number") m[v.index] = v; });
  return m;
}

// Footer badge near the confidence/sources line. Green when every reviewed
// claim is supported; amber when any are partial/unsupported.
function ReviewBadge({ review, open, onToggle }) {
  const allOk = review.supported === review.total;
  const modelShort = review.model ? review.model.replace(/^claude-/, "").replace(/-\d{8}$/, "") : "";
  const cost = review.usage && typeof review.usage.estimatedCostUsd === "number"
    ? " · $" + review.usage.estimatedCostUsd.toFixed(4) : "";
  const title = (review.summary || "") + (modelShort ? " · reviewed by " + (review.model) : "") + (cost ? cost : "");
  return (
    <button className={"review-badge " + (allOk ? "ok" : "warn") + (open ? " open" : "")}
      onClick={onToggle} aria-expanded={open} title={title}>
      <Icon name={allOk ? "shield" : "alert"} />
      <span className="rb-lvl">{allOk ? "Reviewed" : "Reviewed · check flags"}</span>
      <span className="rb-count">{review.supported}/{review.total} verified</span>
      <Icon name="chevron" className="rb-chev" />
    </button>
  );
}

// Expandable details listing each flagged (partial/unsupported) claim + note,
// mirroring ConfidenceDetail.
function ReviewDetail({ review, sentences }) {
  const allOk = review.supported === review.total;
  const flagged = (review.sentences || []).filter(v => v.verdict !== "supported");
  return (
    <div className={"review-detail " + (allOk ? "ok" : "warn")}>
      <p className="rd-summary">{review.summary}</p>
      {flagged.length === 0 ? (
        <div className="rd-item ok">
          <span className="verdict supported">✓</span>
          <span>All {review.total} reviewed {review.total === 1 ? "claim was" : "claims were"} fully supported by their cited source.</span>
        </div>
      ) : (
        <div className="rd-list">
          {flagged.map((v, k) => {
            const s = sentences[v.index];
            return (
              <div className={"rd-item " + v.verdict} key={k}>
                <span className={"verdict " + v.verdict}>{VERDICT_GLYPH[v.verdict]}</span>
                <div className="rd-body">
                  <div className="rd-claim">{s ? s.text : "(claim " + v.index + ")"}</div>
                  <div className="rd-note"><b>{VERDICT_WORD[v.verdict]}</b> — {v.note}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="rd-foot">
        Reviewed by {review.model}
        {review.usage && typeof review.usage.estimatedCostUsd === "number" && (
          <> · ${review.usage.estimatedCostUsd.toFixed(4)}</>
        )}
      </div>
    </div>
  );
}

function TutorMessage({ msg, onOpenCite, selectedKey }) {
  const [confOpen, setConfOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const notesOnly = msg.mode === "notesOnly";
  const visible = msg._visible == null ? msg.sentences.length : msg._visible;
  const streaming = msg._streaming;
  const done = !streaming;
  const review = msg.review;
  const verdictByIndex = verdictMap(review);
  return (
    <div className="msg">
      <div className="msg-row">
        <span className="msg-ava tutor">AI</span>
        <span className="msg-who">Tutor</span>
        {notesOnly && <span className="notes-only-tag" title="This answer was generated in notes-only mode"><Icon name="book" /> notes-only</span>}
        {review && <span className="notes-only-tag review" title="Each claim was fact-checked against its cited source"><Icon name="shield" /> reviewed</span>}
      </div>
      <div className="bubble-tutor">
        <AnswerBody sentences={msg.sentences} visibleCount={visible} streaming={streaming}
          onOpenCite={onOpenCite} selectedKey={selectedKey} verdictByIndex={done ? verdictByIndex : null} />
        {done && notesOnly && msg.boundary && (
          <div className="answer-boundary"><Icon name="book" /> {msg.boundary}</div>
        )}
        {done && (
          <>
            <div className="answer-foot">
              <ConfidenceBadge level={msg.confidence} open={confOpen} onToggle={() => setConfOpen(v => !v)} />
              {review && <ReviewBadge review={review} open={reviewOpen} onToggle={() => setReviewOpen(v => !v)} />}
              <span className="src-count">
                {msg.sources} cited {msg.sources === 1 ? "note" : "notes"} · {countNoteCitations(msg.sentences)} citations
                {msg.usage && <span className="msg-cost" title={"Model: " + msg.usage.model + " · in " + msg.usage.inputTokens + " / out " + msg.usage.outputTokens + " tokens"}> · ${msg.usage.estimatedCostUsd.toFixed(4)}</span>}
              </span>
            </div>
            {confOpen && <ConfidenceDetail level={msg.confidence} reason={msg.reason} sentences={msg.sentences} />}
            {reviewOpen && review && <ReviewDetail review={review} sentences={msg.sentences} />}
          </>
        )}
      </div>
    </div>
  );
}

// retrieved entries are { label, title }
function Thinking({ phase, retrieved, notesOnly, review }) {
  const composing = phase === "thinking" || phase === "reviewing";
  return (
    <div className="msg">
      <div className="msg-row"><span className="msg-ava tutor">AI</span><span className="msg-who">Tutor</span>{notesOnly && <span className="notes-only-tag"><Icon name="book" /> notes-only</span>}{review && <span className="notes-only-tag review"><Icon name="shield" /> strict review</span>}</div>
      <div className="bubble-tutor">
        <div className="thinking">
          <div className="think-line">
            {phase === "retrieving"
              ? <><span className="spin" /> {notesOnly ? "Searching your notes (strict)" : "Searching your notes"}<span className="dots"><span>.</span><span>.</span><span>.</span></span></>
              : <><Icon name="check" className="check" /> Found {retrieved.length} relevant {retrieved.length === 1 ? "note" : "notes"}</>}
          </div>
          <div className="retrieve-wrap">
            {retrieved.map((r, i) => (
              <span className="retrieve-chip" key={i} style={{ opacity: phase === "retrieving" ? 0.5 : 1 }}>
                <Icon name="book" /> {r.label ? r.label + " — " + r.title : (r.title || r)}
              </span>
            ))}
          </div>
          {composing && (
            <div className="think-line"><span className="spin" /> {review ? "Composing & reviewing each claim" : notesOnly ? "Composing a notes-only answer" : "Composing a grounded answer"}<span className="dots"><span>.</span><span>.</span><span>.</span></span></div>
          )}
        </div>
      </div>
    </div>
  );
}

// Provider safeguard badge — green when answers come from the real Anthropic
// model, amber "MOCK" when the backend has no API key (so a mock answer can
// never be mistaken for a real one).
function ProviderBadge({ info }) {
  if (!info) return null;
  if (info.provider === "anthropic") {
    const label = info.model
      ? info.model.replace(/^claude-/, "Claude ").replace(/-/g, " ").replace(/\b\w/g, m => m.toUpperCase())
      : "Claude";
    return <span className="provider-badge live" title={"Answers from " + (info.model || "Anthropic")}><span className="pb-dot" /> {label}</span>;
  }
  if (info.provider === "mock") {
    return <span className="provider-badge mock" title="No ANTHROPIC_API_KEY — deterministic mock answers"><Icon name="quote" /> MOCK · no API key</span>;
  }
  return <span className="provider-badge unknown" title="Could not reach the backend health endpoint">provider ?</span>;
}

export function ChatPanel({ onOpenCite, selectedKey, onClose, hasSource, providerInfo, style }) {
  const { thread, setThread, conversations, activeId, newConversation, switchTo, rename, remove } = useConversations();
  const [convoOpen, setConvoOpen] = useState(false);
  const [phase, setPhase] = useState("idle"); // idle | retrieving | thinking
  const [input, setInput] = useState("");
  const [notesOnly, setNotesOnly] = useState(false);
  const [review, setReview] = useState(false);
  const [pendingMode, setPendingMode] = useState("full");
  const [pendingReview, setPendingReview] = useState(false);
  const [retrieved, setRetrieved] = useState([]);
  const [error, setError] = useState(null);
  const bodyRef = useRef(null);
  const taRef = useRef(null);
  const timers = useRef([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const busy = phase !== "idle";

  const scrollDown = useCallback(() => {
    requestAnimationFrame(() => { if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight; });
  }, []);
  // Auto-scroll only when a message is added or the phase changes — NOT on every
  // render. (Streaming reveal scrolls explicitly below.) This stops a citation
  // click — which re-renders the panel — from yanking the answer to the bottom.
  useEffect(() => { scrollDown(); }, [thread.length, phase]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const after = (ms, fn) => { const t = setTimeout(fn, ms); timers.current.push(t); return t; };

  async function send(text) {
    if (busy || !text.trim()) return;
    const mode = notesOnly ? "notesOnly" : "full";
    setPendingMode(mode);
    setPendingReview(review);
    setError(null);
    setRetrieved([]);
    setInput("");

    // Build conversation history from the CURRENT thread (before appending the
    // new user message): pair each user msg with the following tutor msg, skip
    // any streaming/incomplete tutor reply, keep the last 6 pairs.
    const history = [];
    for (let i = 0; i < thread.length - 1; i++) {
      const u = thread[i];
      const a = thread[i + 1];
      if (u.role === "user" && a.role === "tutor" && !a._streaming && Array.isArray(a.sentences)) {
        history.push({ question: u.text, answer: a.sentences.map(s => s.text).join("") });
      }
    }
    const recentHistory = history.slice(-6);

    setThread(t => [...t, { role: "user", text: text.trim() }]);
    setPhase("retrieving");
    scrollDown();

    try {
      const result = await chatApi({ question: text.trim(), mode, review, history: recentHistory });
      // surface retrieved list for the "found N notes" UI, then a brief
      // "composing"/"reviewing" beat before revealing the answer (mirrors the prototype).
      setRetrieved(result.retrieved || []);
      setPhase(review ? "reviewing" : "thinking");
      scrollDown();
      after(650, () => {
        setPhase("idle");
        const base = {
          role: "tutor", mode,
          sentences: result.sentences || [],
          confidence: result.confidence,
          reason: result.reason,
          boundary: result.boundary,
          sources: result.sources,
          usage: result.usage,
          review: result.review,
          _visible: 0, _streaming: true,
        };
        setThread(t => [...t, base]);
        streamSentences(0, (result.sentences || []).length);
      });
    } catch (e) {
      setPhase("idle");
      setError(e.message || "The tutor request failed. Please try again.");
      scrollDown();
    }
  }

  function streamSentences(i, total) {
    if (i > total) {
      setThread(t => t.map((m, idx) => idx === t.length - 1 ? { ...m, _streaming: false, _visible: total } : m));
      return;
    }
    setThread(t => t.map((m, idx) => idx === t.length - 1 ? { ...m, _visible: i } : m));
    scrollDown();
    after(i === 0 ? 200 : 380, () => streamSentences(i + 1, total));
  }

  return (
    <section className={"panel chat" + (hasSource ? "" : " no-source")} style={style} aria-label="AI tutor chat">
      <div className="panel-head">
        <span className="msg-ava tutor" style={{ width: 24, height: 24 }}>AI</span>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <span className="ph-title">Tutor</span>
          <span className="ph-sub">grounded in your notes</span>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
          <div className="convo-control">
            <button className="convo-new" onClick={() => { newConversation(); setConvoOpen(false); }} title="Start a new conversation">
              <Icon name="plus" /> New
            </button>
            <button className={"icon-btn" + (convoOpen ? " active" : "")} onClick={() => setConvoOpen(v => !v)}
              title="Saved conversations" aria-haspopup="true" aria-expanded={convoOpen}>
              <Icon name="layers" />
            </button>
            {convoOpen && (
              <>
                <div className="convo-scrim" onClick={() => setConvoOpen(false)} />
                <div className="convo-menu" role="menu" aria-label="Saved conversations">
                  <div className="convo-menu-head">Conversations</div>
                  <div className="convo-list">
                    {conversations.map(c => (
                      <div key={c.id} className={"convo-row" + (c.id === activeId ? " active" : "")}
                        onClick={() => { switchTo(c.id); setConvoOpen(false); }} role="menuitem">
                        <div className="convo-row-main">
                          <span className="convo-title">{c.title || "New conversation"}</span>
                          <span className="convo-time">{relativeTime(c.updatedAt)}</span>
                        </div>
                        <div className="convo-row-acts">
                          <button className="convo-act" title="Rename"
                            onClick={(e) => { e.stopPropagation(); const t = window.prompt("Rename conversation", c.title || ""); if (t != null) rename(c.id, t); }}>
                            <Icon name="edit" />
                          </button>
                          <button className="convo-act danger" title="Delete"
                            onClick={(e) => { e.stopPropagation(); if (window.confirm("Delete this conversation?")) remove(c.id); }}>
                            <Icon name="close" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
          <ProviderBadge info={providerInfo} />
          <button className="icon-btn" onClick={onClose} title="Hide tutor"><Icon name="close" /></button>
        </div>
      </div>

      <div className="chat-modes" role="group" aria-label="Answer modes">
        <button className={"mode-chip" + (notesOnly ? " on" : "")} aria-pressed={notesOnly}
          onClick={() => setNotesOnly(v => !v)}
          title="Notes-only: answer drawn only from your notes — no inference or general knowledge">
          <Icon name="book" /> Notes-only
        </button>
        <button className={"mode-chip" + (review ? " on" : "")} aria-pressed={review}
          onClick={() => setReview(v => !v)}
          title="Strict review: fact-check each claim against its cited source (slower, +cost)">
          <Icon name="shield" /> Strict review
        </button>
      </div>

      <div className="panel-body" ref={bodyRef}>
        <div className="chat-body">
          {thread.length === 0 && !busy && !error && (
            <div className="msg">
              <div className="bubble-tutor" style={{ color: "var(--ink-faint)" }}>
                Ask anything about your imported notes. Every claim in my answer is cited — click a chip to jump to the exact source.
              </div>
            </div>
          )}
          {thread.map((m, i) => (
            m.role === "user"
              ? <div className="msg" key={i}><div className="bubble-user">{m.text}</div></div>
              : <TutorMessage key={i} msg={m} onOpenCite={onOpenCite} selectedKey={selectedKey} />
          ))}
          {busy && <Thinking phase={phase} retrieved={retrieved} notesOnly={pendingMode === "notesOnly"} review={pendingReview} />}
          {error && (
            <div className="msg">
              <div className="bubble-tutor" style={{ borderColor: "var(--bad, #B0593F)" }}>
                <div className="think-line" style={{ color: "var(--bad, #B0593F)" }}><Icon name="close" /> {error}</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {!busy && (composerOpen || thread.length === 0) && (
        <div className="suggests">
          {["Summarise this week's key terms", "Explain the main concept in my notes"].map((s, i) => (
            <button className="suggest" key={i} onClick={() => send(s)}>{s}</button>
          ))}
        </div>
      )}

      {composerOpen ? (
        <div className="composer">
          <div className="composer-box">
            <textarea ref={taRef} rows={1} value={input} placeholder="Ask about your notes…" autoFocus
              onChange={(e) => { setInput(e.target.value); e.target.style.height = "auto"; e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px"; }}
              onBlur={() => { if (!input.trim()) setComposerOpen(false); }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }} />
            <button className="send-btn" disabled={busy || !input.trim()} onClick={() => send(input)} title="Send">
              <Icon name="send" />
            </button>
          </div>
          <div className="composer-hint">{notesOnly ? "Notes-only · stays within your imported notes" : "Every claim is cited · click a chip to see the source"}</div>
        </div>
      ) : (
        // Collapsed: a thin bar that frees vertical space for reading. Click to type.
        <button className="composer-collapsed" onClick={() => { setComposerOpen(true); requestAnimationFrame(() => taRef.current && taRef.current.focus()); }}>
          <Icon name="edit" /><span>Ask about your notes…</span><Icon name="send" className="cc-send" />
        </button>
      )}
    </section>
  );
}

// ---------------- SourcePanel ----------------
// `cite` (note) shape from App:
//   { kind:"note", sectionId, label, quotes:[{citedText,startChar,endChar}] }
// `inferCite` (ungrounded) shape:
//   { kind:"inference"|"gk" }
//
// Highlight strategy: the backend guarantees citedText is verbatim within
// section.md AND that [startChar,endChar) are exact indices into section.md.
// parseBlocks stamps each block with its source char range (_start/_end), so
// we highlight every block overlapping the cited range — robust to markdown
// noise (image embeds, nested lists, multi-sentence spans). Multiple
// citations on a sentence → multi-span nav.
export function SourcePanel({ cite, inferCite, getClo, onClose, onOpenInReader, mobileSheet, style }) {
  const bodyRef = useRef(null);
  const spanRefs = useRef({});
  const [navIdx, setNavIdx] = useState(0);
  const [sheetIn, setSheetIn] = useState(false);

  const isNote = cite && cite.kind === "note";
  const found = isNote ? getClo(cite.sectionId) : null;
  const clo = found ? found.clo : null;
  const file = found ? found.file : null;

  const cites = isNote && cite.quotes ? cite.quotes : [];
  // one [start,end] range per citation → one nav step each
  const ranges = cites.map(q => [q.startChar, q.endChar]);
  // The clicked citation is quotes[0] (openCite puts it first); the active span
  // is ranges[navIdx]. Track both so re-clicking a DIFFERENT citation in the
  // SAME section (sectionId + count unchanged) still resets + re-centers.
  const clickedStart = cites[0] ? cites[0].startChar : null;
  const activeStart = ranges[navIdx] ? ranges[navIdx][0] : null;
  const activeEnd = ranges[navIdx] ? ranges[navIdx][1] : null;

  useEffect(() => { setNavIdx(0); }, [cite && cite.sectionId, cites.length, clickedStart]);
  useEffect(() => {
    if (!mobileSheet) { setSheetIn(false); return; }
    const t = setTimeout(() => setSheetIn(true), 20);
    return () => clearTimeout(t);
  }, [mobileSheet]);
  const rootCls = "panel source" + (mobileSheet ? (sheetIn ? " sheet-open" : "") : "");

  useLayoutEffect(() => {
    if (!found || !bodyRef.current) return;
    const container = bodyRef.current;
    // A citation can span SEVERAL blocks — gather every active-highlight block,
    // not just the last ref, so we center the whole span (not its bottom).
    const els = container.querySelectorAll(".md-hl-block.hl-active");
    if (els.length === 0) return;
    const cTop = container.getBoundingClientRect().top;
    let top = Infinity, bottom = -Infinity;
    els.forEach((el) => {
      const r = el.getBoundingClientRect();
      top = Math.min(top, r.top);
      bottom = Math.max(bottom, r.bottom);
    });
    // Center the highlight's MIDDLE in the viewport.
    const mid = container.scrollTop + (top + bottom) / 2 - cTop;
    container.scrollTo({ top: Math.max(0, mid - container.clientHeight / 2), behavior: "smooth" });
    els.forEach((el) => { el.classList.remove("pulse"); void el.offsetWidth; el.classList.add("pulse"); });
  }, [cite && cite.sectionId, activeStart, activeEnd, found]);

  if (!found || !clo) {
    const inf = inferCite;
    return (
      <aside className={rootCls} style={style} aria-label="Citation source">
        <div className="panel-head">
          <Icon name="quote" />
          <span className="ph-title">Source</span>
          <button className="icon-btn" style={{ marginLeft: "auto" }} onClick={onClose}><Icon name="close" /></button>
        </div>
        <div className="source-empty">
          {inf ? (
            <>
              <span className={"chip " + (inf.kind === "inference" ? "infer" : "gk")} style={{ marginLeft: 0, fontSize: 12, padding: "4px 9px", cursor: "default" }}>
                [{inf.kind === "inference" ? "in" : "gk"}]
              </span>
              <div className="se-t">{inf.kind === "inference" ? "Tutor inference" : "General knowledge"}</div>
              <div className="se-d">{ungroundedExplainer(inf.kind, inf.explanation)}</div>
              <div className="se-d" style={{ fontSize: 12, color: "var(--ink-faint)" }}>
                This claim is <b>not</b> traceable to a sentence in your notes — treat it as reasoning, not source.
              </div>
            </>
          ) : (
            <>
              <Icon name="quote" className="se-ico" />
              <div className="se-t">No citation open</div>
              <div className="se-d">Click a citation chip in the tutor's answer to see the exact sentence highlighted here.</div>
            </>
          )}
        </div>
      </aside>
    );
  }

  // setRef is a no-op now — the scroll-centering effect finds the highlighted
  // elements via `.md-hl-block.hl-active` in the DOM (handles multi-block spans).
  const hl = { ranges, active: navIdx, setRef: () => {} };

  return (
    <aside className={rootCls} style={style} aria-label="Citation source">
      <div className="source-head">
        <div className="sh-top">
          <span className="sh-eyebrow">Evidence</span>
          <button className="icon-btn" style={{ marginLeft: "auto" }} onClick={onClose} title="Close source"><Icon name="close" /></button>
        </div>
        <div className="source-card">
          <span className="sc-badge">{cite.label}</span>
          <div className="sc-meta">
            <span className="sc-note">{clo.clo ? clo.clo + ": " : ""}{clo.title}</span>
            <span className="sc-where">{file.name}{file.week != null ? " · Week " + file.week : ""} · {cites.length} citation{cites.length > 1 ? "s" : ""}</span>
          </div>
          <div className="sc-open"><button onClick={() => onOpenInReader(clo.id)}>Open note</button></div>
        </div>
      </div>

      <div className="panel-body" ref={bodyRef}>
        <article className="source-body">
          <div className="source-prose md-prose">
            <h1 className="md-h md-h1 clo-title">{clo.clo ? clo.clo + ": " : ""}{clo.title}</h1>
            <Markdown blocks={clo.blocks} hl={hl} />
          </div>
        </article>
      </div>

      <div className="source-nav">
        <span>Highlighted span {cites.length > 1 ? (navIdx + 1) + " of " + cites.length : "1 of 1"}</span>
        {cites.length > 1 && (
          <div className="sn-btns">
            <button onClick={() => setNavIdx(i => (i - 1 + cites.length) % cites.length)} title="Previous span"><Icon name="up" /></button>
            <button onClick={() => setNavIdx(i => (i + 1) % cites.length)} title="Next span"><Icon name="down" /></button>
          </div>
        )}
      </div>
    </aside>
  );
}
