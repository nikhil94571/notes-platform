# Notes Platform

## Project
A new note-taking app. Code lives here (`/Users/nikhil/Automations/notes-platform`);
session history and ideas are logged into the **"note platform"** Obsidian vault.

## How context/logging works
- **Run Claude Code from this repo** (`/Users/nikhil/Automations/notes-platform`), not from the vault.
- `CC-Session-Logs/` here is a **symlink** into the vault → `…/note platform/Sessions/`.
  - `/preserve` and `/compress` write session logs straight into the vault.
  - `/resume` reads this CLAUDE.md + those logs.
- This CLAUDE.md anchors project-root detection, so the skills resolve here regardless
  of how deep in the tree you launch from.

## Phase
App built and working end to end.
- **Backend** (`backend/`, Node + TS, ESM, tsx): ingest → retrieve → answer pipeline.
  - `ingest/` (markdown → CLO/section chunks), `retrieve/` (BM25 lexical top-K),
    `answer/` (mock + real Claude provider behind one interface), `api/` (Express HTTP),
    plus an end-to-end `cli.ts`. Covered by vitest (retrieve, answer, ingest/chunk stress,
    HTTP endpoint tests in mock mode).
- **Frontend** (`frontend/`): migrated to a Vite + React app, wired to the backend API
  (`src/api.js`) — import/staging, vault browser, and chat.
- **Citations**: real Claude Citations integration is working — answers return verbatim
  char-offset spans (`citedText === section.md.slice(startChar, endChar)`) that drive
  click-to-highlight in the UI. The deterministic mock provider mirrors the same shape
  offline (no key, no cost).

## Next steps
- Run /preserve or /compress at the end of a session to keep building history.
