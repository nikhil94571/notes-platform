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
Setup. No app code yet.

## Next steps
- Scaffold the app.
- Run /preserve or /compress at the end of a session to start building history.
