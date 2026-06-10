/* ============================================================
   CONVERSATIONS — localStorage-backed multi-conversation store.

   Persists { conversations: Conversation[], activeId } under
   "uninotes_conversations". A Conversation is
     { id, title, createdAt, updatedAt, thread: Message[] }
   where Message is the same shape ChatPanel already uses.

   useConversations() returns the active conversation's thread plus a
   setThread(updater) that behaves like a useState setter but only ever
   touches the active conversation (and auto-derives its title from the
   first user message). The rest of the API manages the list.
   ============================================================ */
import { useState, useEffect, useCallback } from "react";

const KEY = "uninotes_conversations";

function uid() {
  return "c" + Date.now() + Math.random().toString(36).slice(2, 8);
}

function emptyConversation() {
  const now = Date.now();
  return { id: uid(), title: "", createdAt: now, updatedAt: now, thread: [] };
}

// Derive a tidy title from the first user message's text (trimmed, ~40 chars).
function deriveTitle(thread) {
  const first = thread.find((m) => m && m.role === "user" && m.text);
  if (!first) return "";
  const t = first.text.trim().replace(/\s+/g, " ");
  return t.length > 40 ? t.slice(0, 40).trimEnd() + "…" : t;
}

// Load + validate persisted state; fall back to a single empty conversation.
function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY));
    if (raw && Array.isArray(raw.conversations) && raw.conversations.length) {
      const conversations = raw.conversations
        .filter((c) => c && c.id && Array.isArray(c.thread))
        .map((c) => ({
          id: c.id,
          title: typeof c.title === "string" ? c.title : "",
          createdAt: c.createdAt || Date.now(),
          updatedAt: c.updatedAt || c.createdAt || Date.now(),
          thread: c.thread,
        }));
      if (conversations.length) {
        const activeId = conversations.some((c) => c.id === raw.activeId)
          ? raw.activeId
          : conversations[0].id;
        return { conversations, activeId };
      }
    }
  } catch (e) { /* fall through to a fresh store */ }
  const fresh = emptyConversation();
  return { conversations: [fresh], activeId: fresh.id };
}

// Compact relative timestamp for the conversations list ("just now", "5m", …).
export function relativeTime(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + "h ago";
  const d = Math.round(h / 24);
  if (d < 7) return d + "d ago";
  try { return new Date(ts).toLocaleDateString(); } catch (e) { return d + "d ago"; }
}

export function useConversations() {
  const [state, setState] = useState(load);

  // Persist on every change (mirrors the uninotes_mdstyle try/catch pattern).
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
  }, [state]);

  const active = state.conversations.find((c) => c.id === state.activeId) || state.conversations[0];
  const thread = (active && active.thread) || [];

  // useState-setter-compatible: accepts a function (prev => next) or a value,
  // updates ONLY the active conversation's thread, bumps updatedAt, and
  // auto-derives the title if it's still empty.
  const setThread = useCallback((updater) => {
    setState((s) => {
      const conversations = s.conversations.map((c) => {
        if (c.id !== s.activeId) return c;
        const nextThread = typeof updater === "function" ? updater(c.thread) : updater;
        const title = c.title || deriveTitle(nextThread);
        return { ...c, thread: nextThread, title, updatedAt: Date.now() };
      });
      return { ...s, conversations };
    });
  }, []);

  const newConversation = useCallback(() => {
    const c = emptyConversation();
    setState((s) => ({ conversations: [c, ...s.conversations], activeId: c.id }));
    return c.id;
  }, []);

  const switchTo = useCallback((id) => {
    setState((s) => (s.conversations.some((c) => c.id === id) ? { ...s, activeId: id } : s));
  }, []);

  const rename = useCallback((id, title) => {
    setState((s) => ({
      ...s,
      conversations: s.conversations.map((c) =>
        c.id === id ? { ...c, title: (title || "").trim(), updatedAt: Date.now() } : c
      ),
    }));
  }, []);

  const remove = useCallback((id) => {
    setState((s) => {
      const rest = s.conversations.filter((c) => c.id !== id);
      if (!rest.length) {
        const fresh = emptyConversation();
        return { conversations: [fresh], activeId: fresh.id };
      }
      let activeId = s.activeId;
      if (activeId === id) {
        // fall back to the most-recently-updated remaining conversation
        activeId = rest.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0].id;
      }
      return { conversations: rest, activeId };
    });
  }, []);

  // sorted (most-recent first) for display
  const conversations = state.conversations.slice().sort((a, b) => b.updatedAt - a.updatedAt);

  return { thread, setThread, conversations, activeId: state.activeId, newConversation, switchTo, rename, remove };
}
