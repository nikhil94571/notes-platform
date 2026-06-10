/* ============================================================
   API SERVER — Express HTTP layer over the ingest/retrieve/answer
   pipeline. Implements the contract in types.ts that the frontend
   consumes. Vault persists to ./data/vault.json.
   ============================================================ */

import express from "express";
import cors from "cors";
import { join } from "node:path";
import { loadConfig } from "../config.js";
import { VaultStore } from "../vault-store.js";
import { buildFile, previewSplit } from "../ingest/chunker.js";
import { retrieve } from "../retrieve/retriever.js";
import { createEmbeddingProvider } from "../retrieve/embeddings.js";
import { VectorStore } from "../retrieve/vector-store.js";
import { embedVault } from "../retrieve/vectorize.js";
import { hybridRetrieve } from "../retrieve/hybrid.js";
import { createReranker } from "../retrieve/rerank.js";
import { createDecomposer, planRetrieve, type Decomposer } from "../retrieve/plan.js";
import { createContextualizer } from "../answer/contextualize.js";
import { createAnswerProvider } from "../answer/engine.js";
import { createReviewer } from "../answer/review.js";
import { createClassifier } from "../answer/classify.js";
import type {
  IngestRequest,
  IngestResponse,
  PreviewRequest,
  PreviewResponse,
  VaultResponse,
  ChatRequest,
  ChatResponse,
  AnswerMode,
} from "../types.js";

const cfg = loadConfig();
const store = new VaultStore(join(process.cwd(), "data", "vault.json"));
const provider = createAnswerProvider({
  provider: cfg.provider,
  apiKey: cfg.anthropicApiKey,
  model: cfg.model,
});

// Vector-retrieval layer: an embedding provider + persisted vector store.
// Used for hybrid retrieval; the store is embedded at boot and on ingest.
const embeddingProvider = createEmbeddingProvider({
  provider: cfg.embeddingProvider,
  apiKey: cfg.openaiApiKey,
  model: cfg.embeddingModel,
  dims: cfg.embeddingDims ?? undefined,
});
const vectorStore = new VectorStore(join(process.cwd(), "data", "embeddings.json"));

// Reranker: same provider as the answer provider (anthropic ⇒ LLM reranker,
// mock ⇒ mock reranker; NoopReranker when cfg.rerank is off).
const reranker = createReranker({
  enabled: cfg.rerank,
  provider: cfg.provider,
  apiKey: cfg.anthropicApiKey,
  model: cfg.rerankModel,
});

// Reviewer: provider mirrors the answer provider (anthropic ⇒ Sonnet LLM
// reviewer, mock ⇒ MockReviewer). Built once at boot; only invoked per-request
// when the chat body sets `review: true`.
const reviewer = createReviewer({
  provider: cfg.reviewProvider,
  apiKey: cfg.anthropicApiKey,
  model: cfg.reviewModel,
});

// Classifier: provider mirrors the answer provider (anthropic ⇒ Haiku LLM
// classifier, mock ⇒ MockClassifier). Built once at boot; invoked per-request
// after the answer (and before any review) when cfg.classify is on.
const classifier = createClassifier({
  provider: cfg.classifyProvider,
  apiKey: cfg.anthropicApiKey,
  model: cfg.classifyModel,
});

// Decomposer: splits multi-part prompts into per-question search queries
// (anthropic ⇒ Haiku LLM decomposer, mock ⇒ MockDecomposer). Built once at
// boot. When cfg.decompose is off we force the single retrieval path by passing
// a decomposer that always returns [question] (and planRetrieve's multi path
// only triggers on a >1 split), so single-question behaviour is identical.
const decomposer: Decomposer = cfg.decompose
  ? createDecomposer({
      provider: cfg.decomposeProvider,
      apiKey: cfg.anthropicApiKey,
      model: cfg.decomposeModel,
    })
  : { name: "off", decompose: async (q: string) => [q] };

// Contextualizer: rewrites a referring follow-up ("explain that more") into a
// standalone query for retrieval, using the conversation history. Mirrors the
// answer provider (anthropic ⇒ Haiku, mock ⇒ deterministic). With no history it
// returns the question unchanged, so single-shot questions are unaffected.
const contextualizer = createContextualizer({
  provider: cfg.decomposeProvider,
  apiKey: cfg.anthropicApiKey,
  model: cfg.decomposeModel,
});

const app = express();
app.use(cors());
app.use(express.json({ limit: "8mb" }));

// Small async wrapper so thrown errors become 500s instead of crashing.
const wrap =
  (fn: (req: express.Request, res: express.Response) => unknown) =>
  (req: express.Request, res: express.Response) =>
    Promise.resolve(fn(req, res)).catch((e) => {
      console.error(e);
      res.status(500).json({ error: e instanceof Error ? e.message : "Internal error" });
    });

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, provider: provider.name, model: cfg.model, files: store.list().length });
});

// Preview how a single file would split (drives the import "detect & adjust" UI).
app.post(
  "/api/preview",
  wrap((req, res) => {
    const body = req.body as PreviewRequest;
    if (typeof body?.content !== "string") return res.status(400).json({ error: "content required" });
    const levels = body.levels ?? (body.level != null ? [body.level] : undefined);
    const out: PreviewResponse = previewSplit(body.content, levels);
    res.json(out);
  }),
);

// Ingest one or more markdown files into the vault.
app.post(
  "/api/ingest",
  wrap(async (req, res) => {
    const body = req.body as IngestRequest;
    if (!Array.isArray(body?.files) || body.files.length === 0)
      return res.status(400).json({ error: "files[] required" });
    const built = body.files.map((f) =>
      buildFile({
        name: f.name || "Untitled note",
        week: f.week ?? null,
        md: f.content || "",
        levels: f.levels,
        level: f.level,
      }),
    );
    store.add(built);
    // Embed the freshly-built files into the vector store (best-effort: a
    // failure here must not fail the ingest — hybrid falls back to lexical).
    try {
      const { embedded, cached } = await embedVault(built, embeddingProvider, vectorStore);
      console.log(`ingest: embedded ${embedded} section(s), ${cached} cached (${embeddingProvider.name})`);
    } catch (e) {
      console.warn(`ingest: embedding failed, lexical-only until re-embedded: ${e instanceof Error ? e.message : e}`);
    }
    const out: IngestResponse = { files: built };
    res.json(out);
  }),
);

// List the whole vault.
app.get(
  "/api/vault",
  wrap((_req, res) => {
    const out: VaultResponse = { files: store.list() };
    res.json(out);
  }),
);

// Remove a file from the vault.
app.delete(
  "/api/vault/:id",
  wrap((req, res) => {
    const ok = store.remove(req.params.id ?? "");
    res.json({ removed: ok });
  }),
);

// The core: retrieve relevant sections + answer with citations.
app.post(
  "/api/chat",
  wrap(async (req, res) => {
    const body = req.body as ChatRequest;
    if (typeof body?.question !== "string" || !body.question.trim())
      return res.status(400).json({ error: "question required" });

    const files = store.resolve(body.fileIds);
    if (files.length === 0) return res.status(400).json({ error: "vault is empty — ingest notes first" });

    const mode: AnswerMode = body.mode === "notesOnly" ? "notesOnly" : "full";

    // Conversation history (oldest→newest), validated + capped. Used to (a)
    // resolve a referring follow-up into a standalone retrieval query, and (b)
    // give the answer model conversational context.
    const history = (Array.isArray(body.history) ? body.history : [])
      .filter((t) => t && typeof t.question === "string" && typeof t.answer === "string")
      .slice(-6);
    // A follow-up ("explain that more") only retrieves well once resolved against
    // the history; no-op when there's no history.
    const retrievalQuery = await contextualizer.contextualize(body.question, history);

    // Retrieve a WIDER pool when reranking, else just the answer's top-K.
    const poolSize = cfg.rerank ? cfg.rerankCandidates : cfg.retrieveTopK;
    // retrievePool closes over the configured hybrid/lexical choice + pool size,
    // so planRetrieve stays pure (it only ever touches its injected deps).
    const retrievePool = (q: string) =>
      cfg.retriever === "hybrid"
        ? hybridRetrieve(q, files, { topK: poolSize, store: vectorStore, embeddingProvider })
        : Promise.resolve(retrieve(q, files, { topK: poolSize }));
    // planRetrieve runs the single path for normal questions (IDENTICAL to
    // before) and the multi path for detected multi-part prompts: decompose →
    // retrieve+rerank per subquery → union.
    const retrieved = await planRetrieve(retrievalQuery, files, {
      retrievePool,
      reranker,
      decomposer,
      rerank: cfg.rerank,
      singleTopK: cfg.retrieveTopK,
      singleMaxK: cfg.rerankMaxK,
      multiPerQuery: cfg.multiPerQuery,
      multiMaxTotal: cfg.multiMaxTotal,
    });
    let result: ChatResponse = await provider.answer({ question: body.question, retrieved, mode, history });
    // Inference-classification pass: recalibrate blanket-flagged uncited
    // sentences + recompute confidence BEFORE the optional review, so review
    // runs over the calibrated answer.
    if (cfg.classify) {
      const sources = retrieved.map((r) => ({
        label:
          r.file.week != null && r.section.cloNum != null
            ? `W${r.file.week}·C${r.section.cloNum}`
            : r.section.label,
        title: r.section.title,
        md: r.section.md,
      }));
      result = await classifier.classify(body.question, result, sources);
    }
    // Strict-review (verification) pass — only when the request opts in.
    if (body.review === true) {
      result.review = await reviewer.review(body.question, result);
    }
    res.json(result);
  }),
);

// Embed the persisted vault at boot so hybrid retrieval works on the first
// query. Best-effort: a failure (e.g. no key) leaves the store empty and
// hybrid degrades to lexical-only.
async function embedOnStartup(): Promise<void> {
  const files = store.list();
  if (cfg.retriever !== "hybrid" || files.length === 0) return;
  try {
    const { embedded, cached } = await embedVault(files, embeddingProvider, vectorStore);
    console.log(`  embeddings: ${embedded} embedded, ${cached} cached (${embeddingProvider.name}, ${embeddingProvider.dims}d)`);
  } catch (e) {
    console.warn(`  embeddings: startup embedding failed — lexical-only until re-embedded: ${e instanceof Error ? e.message : e}`);
  }
}

const server = app.listen(cfg.port, () => {
  const real = provider.name === "anthropic";
  console.log(`\nnotes-platform backend on http://localhost:${cfg.port}`);
  console.log(`  provider=${provider.name}${real ? "" : "  ⚠️  MOCK (deterministic, no real answers — set ANTHROPIC_API_KEY)"}`);
  console.log(`  model=${cfg.model}  vault=${store.list().length} files`);
  console.log(`  retriever=${cfg.retriever}  embeddingProvider=${embeddingProvider.name}`);
  console.log(
    `  rerank=${cfg.rerank ? `on (${reranker.name}, ${cfg.rerankModel}, ${cfg.rerankCandidates}→${cfg.retrieveTopK})` : "off"}`,
  );
  console.log(`  classify=${cfg.classify ? `on (${classifier.name}, ${cfg.classifyModel})` : "off"}`);
  console.log(
    `  decompose=${cfg.decompose ? `on (${decomposer.name}, ${cfg.decomposeModel}, ${cfg.multiPerQuery}/q→${cfg.multiMaxTotal})` : "off"}`,
  );
  console.log(`  memory=on (contextualizer=${contextualizer.name}; history passed to answers)`);
  void embedOnStartup();
});

// Fail loudly instead of silently leaving a stale server in charge of the port.
server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `\n✗ Port ${cfg.port} is already in use — another server (possibly a stale one) is running.\n` +
        `  Free it first, then restart:\n` +
        `    lsof -ti:${cfg.port} | xargs kill\n`,
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});
