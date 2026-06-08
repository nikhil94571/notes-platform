# Notes Platform — cited study

Turn a markdown note vault into a study assistant whose every sentence is backed by a
**verbatim, click-to-highlight citation** into your own notes.

The pipeline is: **markdown vault → CLO/section chunks → lexical retrieve → Claude
Citations answer**. Each answer sentence carries char-offset citations that point at the
exact span of the exact note section the claim came from, so the UI can highlight the
source text on click.

"CLO" (Course Learning Objective) is the user's name for a section; the platform treats
sections generically — any ATX-heading level can be the chunk boundary.

## How it works

1. **Ingest** — a markdown file is split into `Section` chunks at one heading level
   (auto-detected, or forced). `## CLO 4: Serotonin` → `{ cloNum: 4, label: "C4",
   title: "Serotonin" }`. Plain `## Photosynthesis` headings split too, with index labels
   (`C1`, `C2`). A headingless file becomes a single whole-file section.
2. **Retrieve** — a dependency-free BM25 lexical retriever scores every section across the
   vault for a query and returns the top-K (heading text up-weighted ~3x). No embeddings,
   no API key.
3. **Answer** — the retrieved sections are sent to Claude's **Citations API**; the response
   is parsed into per-sentence `AnswerSentence[]`, each citation resolved to a
   `{ sectionId, startChar, endChar, citedText }` span. A deterministic **mock provider**
   reproduces the same shape offline (no key, no cost) for tests and local dev.

## Architecture

```
backend/  (Node + TypeScript, ESM, tsx)
  src/
    types.ts            — domain model + HTTP API contract (single source of truth)
    config.ts           — env-driven config + model pricing / cost estimate
    vault-store.ts      — in-memory vault, persisted to data/vault.json
    ingest/
      markdown.ts       — heading parsing, detectSplitLevel, splitByLevel, parseSectionTitle
      chunker.ts        — buildFile, previewSplit (raw md → VaultFile of Sections)
    retrieve/
      lexical.ts        — tokenize + BM25 primitives
      retriever.ts      — retrieve(query, files, {topK}) → RetrievedSection[]
    answer/
      engine.ts         — createAnswerProvider({provider, apiKey?, model})
      mock.ts           — deterministic MockProvider (no network)
      anthropic.ts      — real Claude Citations provider
      prompts.ts        — answer prompts
    api/server.ts       — Express HTTP layer (health/preview/ingest/vault/chat)
    cli.ts              — end-to-end CLI (also the cost-measurement prototype)
  test/                 — vitest: retrieve, answer, stress (ingest/chunk/retrieve), api (HTTP)

frontend/  (Vite + React)
  src/                  — import/staging UI, vault browser, chat with click-to-highlight
                          citations; talks to the backend via src/api.js
```

### HTTP API

| Method | Path                | Purpose                                            |
|--------|---------------------|----------------------------------------------------|
| GET    | `/api/health`       | liveness + active provider/model/file count        |
| POST   | `/api/preview`      | detect split level + section previews for one file |
| POST   | `/api/ingest`       | build + store `VaultFile`s from markdown           |
| GET    | `/api/vault`        | list the whole vault                               |
| DELETE | `/api/vault/:id`    | remove a file                                       |
| POST   | `/api/chat`         | retrieve + answer with citations (`AnswerResult`)  |

## Run it

**Backend**

```bash
cd backend
npm i
cp .env.example .env     # then add ANTHROPIC_API_KEY, or leave it blank to use the mock
npm run start            # http://localhost:8787
```

**Frontend**

```bash
cd frontend
npm i
npm run dev              # Vite dev server
```

With no `ANTHROPIC_API_KEY`, the backend auto-selects the deterministic mock provider, so
the whole app runs offline (citations still resolve to real char-offset spans).

## CLI

The CLI runs the full ingest → retrieve → cite slice and prints real token usage + cost.

```bash
cd backend
npx tsx src/cli.ts ingest-hps310               # ingest the bundled HPS310 W4–W11 notes
npx tsx src/cli.ts ingest <file-or-dir> ...    # ingest arbitrary .md
npx tsx src/cli.ts list                        # show vault files + sections
npx tsx src/cli.ts ask "<question>"            # grounded answer with citations
npx tsx src/cli.ts ask "<question>" --notes-only   # only answer from the notes
npx tsx src/cli.ts ask "<question>" --mock         # force the offline mock provider
npx tsx src/cli.ts ask "<question>" --topk 8       # override retrieval breadth
```

The vault persists to `backend/data/vault.json`.

## Environment variables

| Var                 | Default            | Meaning                                                        |
|---------------------|--------------------|----------------------------------------------------------------|
| `ANTHROPIC_API_KEY` | —                  | required for real answers; omit to use the deterministic mock  |
| `ANSWER_PROVIDER`   | auto               | `anthropic` \| `mock`; auto = mock when no key is present      |
| `ANSWER_MODEL`      | `claude-opus-4-8`  | model id used for answers and cost estimates                   |
| `PORT`              | `8787`             | backend HTTP port                                              |
| `RETRIEVE_TOP_K`    | `6`                | max sections sent to the model per query                       |

## Cost

Measured per answered message (real Anthropic provider):

- **~$0.05–0.07** on the small HPS310 corpus.
- **~$0.25–0.40** on larger corpora (per the design plan).

The mock provider is free (no API call). Citations are **verbatim char-offset spans**
returned by Claude's Citations API — each `citedText` is guaranteed to equal
`section.md.slice(startChar, endChar)`, which is what powers click-to-highlight.

## Tests

```bash
cd backend
npx vitest run
```

Covers the lexical retriever, the mock answer engine, ingest/chunk/retrieve stress + edge
cases (large files, mixed/unicode headings, empty input, adversarial queries), and the
HTTP endpoints (a real server spawned in mock mode against an ephemeral port + temp vault).
