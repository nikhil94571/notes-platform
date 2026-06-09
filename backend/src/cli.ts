/* ============================================================
   CLI — the core slice: ingest -> retrieve -> cite, end to end.
   Doubles as the cost-measurement prototype (prints real usage).

   Usage:
     tsx src/cli.ts ingest <file-or-dir> [more...]   # build vault from .md
     tsx src/cli.ts ingest-hps310                     # ingest the HPS310 W4-W11 notes
     tsx src/cli.ts list                              # show vault files + sections
     tsx src/cli.ts ask "<question>" [--notes-only] [--lexical] [--no-rerank] [--no-decompose] [--no-classify] [--review] [--mock] [--topk N]
   Vault persists to ./data/vault.json.
   ============================================================ */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { loadConfig } from "./config.js";
import { VaultStore } from "./vault-store.js";
import { buildFile, deriveName, detectWeek } from "./ingest/chunker.js";
import { retrieve } from "./retrieve/retriever.js";
import { createEmbeddingProvider } from "./retrieve/embeddings.js";
import { VectorStore } from "./retrieve/vector-store.js";
import { embedVault } from "./retrieve/vectorize.js";
import { hybridRetrieve } from "./retrieve/hybrid.js";
import { createReranker } from "./retrieve/rerank.js";
import { createDecomposer, isMultiPart, planRetrieve, type Decomposer } from "./retrieve/plan.js";
import { createAnswerProvider } from "./answer/engine.js";
import { createReviewer } from "./answer/review.js";
import { createClassifier } from "./answer/classify.js";
import type { AnswerMode, RetrievedSection, ReviewVerdict } from "./types.js";

const VAULT_PATH = join(process.cwd(), "data", "vault.json");
const EMBEDDINGS_PATH = join(process.cwd(), "data", "embeddings.json");
const HPS310_DIR = "/Users/nikhil/GitHub/nikhil_brain/Uni/Year 3/HPS310 Biological Psych";

function collectMarkdown(paths: string[]): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const entry of readdirSync(p)) out.push(...collectMarkdown([join(p, entry)]));
    } else if (/\.(md|markdown|txt)$/i.test(p)) {
      out.push(p);
    }
  }
  return out;
}

function ingestPaths(paths: string[], store: VaultStore): void {
  const md = collectMarkdown(paths);
  if (md.length === 0) {
    console.error("No .md files found.");
    return;
  }
  const files = md.map((path) => {
    const text = readFileSync(path, "utf8");
    const fname = basename(path, extname(path));
    return buildFile({ name: deriveName(fname, text), week: detectWeek(fname, text), md: text });
  });
  store.add(files);
  console.log(`Ingested ${files.length} file(s), ${files.reduce((n, f) => n + f.sections.length, 0)} sections.`);
}

function ingestHps310(store: VaultStore): void {
  const files = [4, 5, 6, 7, 8, 9, 10, 11].map((w) => {
    const text = readFileSync(join(HPS310_DIR, `Week ${w}`, "notes.md"), "utf8");
    return buildFile({ id: `w${w}`, name: deriveName(`Week ${w}`, text), week: w, md: text });
  });
  store.add(files);
  console.log(`Ingested HPS310 W4-W11: ${files.length} files, ${files.reduce((n, f) => n + f.sections.length, 0)} sections.`);
}

function list(store: VaultStore): void {
  const files = store.list();
  if (files.length === 0) return console.log("Vault is empty. Run `ingest` first.");
  for (const f of files) {
    console.log(`\n${f.name}${f.week != null ? ` (Week ${f.week})` : ""} — ${f.sections.length} sections, split at H${f.splitLevel}`);
    for (const s of f.sections) console.log(`   ${s.label.padEnd(5)} ${s.title}`);
  }
}

/** Build an embedding provider from config (or the mock when --mock is set). */
function buildEmbeddingProvider(cfg: ReturnType<typeof loadConfig>, mock: boolean) {
  return createEmbeddingProvider({
    provider: mock ? "mock" : cfg.embeddingProvider,
    apiKey: cfg.openaiApiKey,
    model: cfg.embeddingModel,
    dims: cfg.embeddingDims ?? undefined,
  });
}

async function embedCmd(store: VaultStore, flags: Record<string, string | boolean>): Promise<void> {
  const cfg = loadConfig();
  const files = store.list();
  if (files.length === 0) return console.log("Vault is empty. Run `ingest` first.");
  const provider = buildEmbeddingProvider(cfg, !!flags["mock"]);
  const vectorStore = new VectorStore(EMBEDDINGS_PATH);
  console.log(`Embedding ${files.reduce((n, f) => n + f.sections.length, 0)} sections via ${provider.name} (${provider.dims}d)…`);
  const t0 = Date.now();
  const { embedded, cached } = await embedVault(files, provider, vectorStore);
  console.log(`Done in ${Date.now() - t0}ms: ${embedded} embedded, ${cached} cached. Store now holds ${vectorStore.size} vectors → ${EMBEDDINGS_PATH}`);
}

async function ask(store: VaultStore, question: string, flags: Record<string, string | boolean>): Promise<void> {
  const cfg = loadConfig();
  const mode: AnswerMode = flags["notes-only"] ? "notesOnly" : "full";
  const provider = createAnswerProvider({
    provider: flags["mock"] ? "mock" : cfg.provider,
    apiKey: cfg.anthropicApiKey,
    model: cfg.model,
  });
  const topK = flags["topk"] ? parseInt(String(flags["topk"]), 10) : cfg.retrieveTopK;

  const files = store.list();
  if (files.length === 0) return console.log("Vault is empty. Run `ingest` first.");

  // Hybrid (lexical+vector) by default when available; --lexical forces lexical.
  const useHybrid = !flags["lexical"] && cfg.retriever === "hybrid";

  // Reranking: on per config unless --no-rerank. Mock answer provider ⇒ mock
  // reranker so the offline path stays network-free.
  const doRerank = cfg.rerank && !flags["no-rerank"];
  const reranker = createReranker({
    enabled: doRerank,
    provider: flags["mock"] ? "mock" : cfg.provider,
    apiKey: cfg.anthropicApiKey,
    model: cfg.rerankModel,
  });
  const poolSize = doRerank ? cfg.rerankCandidates : topK;

  // Decomposition: on per config unless --no-decompose. Mock answer provider ⇒
  // mock decomposer so the offline path stays network-free.
  const doDecompose = cfg.decompose && !flags["no-decompose"];
  const decomposer: Decomposer = doDecompose
    ? createDecomposer({
        provider: flags["mock"] ? "mock" : cfg.decomposeProvider,
        apiKey: cfg.anthropicApiKey,
        model: cfg.decomposeModel,
      })
    : { name: "off", decompose: async (q: string) => [q] };

  const lbl = (r: RetrievedSection) =>
    r.file.week != null && r.section.cloNum != null ? `W${r.file.week}·C${r.section.cloNum}` : r.section.label;

  const t0 = Date.now();

  // retrievePool closes over the configured hybrid/lexical choice + pool size,
  // so planRetrieve stays pure (it only touches its injected deps). The store
  // is built once and reused across subqueries.
  let mode_label: string;
  let retrievePool: (q: string) => Promise<RetrievedSection[]>;
  if (useHybrid) {
    const embedder = buildEmbeddingProvider(cfg, !!flags["mock"]);
    const vectorStore = new VectorStore(EMBEDDINGS_PATH);
    mode_label = vectorStore.size > 0 ? `hybrid (lexical+${embedder.name})` : "lexical (vector store empty — run `embed`)";
    retrievePool = (q) =>
      hybridRetrieve(q, files, { topK: poolSize, store: vectorStore, embeddingProvider: embedder });
  } else {
    mode_label = "lexical";
    retrievePool = (q) => Promise.resolve(retrieve(q, files, { topK: poolSize }));
  }

  // Multi-part prompts: print the decomposed sub-queries before the retrieval
  // lines, so the user sees how their pasted exam was split.
  if (doDecompose && isMultiPart(question)) {
    const subqueries = await decomposer.decompose(question);
    if (subqueries.length > 1) {
      console.log(
        `\n\x1b[2mDecomposed into ${subqueries.length} queries (via ${decomposer.name === "mock" ? "mock" : cfg.decomposeModel}):\x1b[0m`,
      );
      for (const sq of subqueries) console.log(`\x1b[2m   • ${sq}\x1b[0m`);
    }
  }

  // planRetrieve runs the single path for normal questions (IDENTICAL to before)
  // and the multi path for detected multi-part prompts: decompose → per-subquery
  // retrieve+rerank → union (dedupe + cap).
  const retrieved = await planRetrieve(question, files, {
    retrievePool,
    reranker,
    decomposer,
    rerank: doRerank,
    singleTopK: topK,
    singleMaxK: cfg.rerankMaxK,
    multiPerQuery: cfg.multiPerQuery,
    multiMaxTotal: cfg.multiMaxTotal,
  });
  console.log(
    `\n\x1b[2mRetrieved ${retrieved.length} sections via ${mode_label}` +
      `${doRerank ? ` + rerank (${reranker.name === "mock" ? "mock" : cfg.rerankModel})` : ""}:\x1b[0m`,
  );
  for (const r of retrieved) {
    console.log(`\x1b[2m   [${lbl(r)}] ${r.section.title}  (score ${r.score.toFixed(2)})\x1b[0m`);
  }

  console.log(`\n\x1b[2mAnswering with ${provider.name}…\x1b[0m`);
  let result = await provider.answer({ question, retrieved, mode });

  // Inference-classification pass: recalibrate blanket-flagged uncited
  // sentences + recompute confidence, so the per-sentence [inference]/[gk] tags
  // and printed confidence below reflect the calibrated flags. Mock answer ⇒
  // mock classifier so the offline path stays network-free. --no-classify skips.
  const doClassify = cfg.classify && !flags["no-classify"];
  if (doClassify) {
    const classifier = createClassifier({
      provider: flags["mock"] ? "mock" : cfg.classifyProvider,
      apiKey: cfg.anthropicApiKey,
      model: cfg.classifyModel,
    });
    console.log(`\x1b[2mClassifying with ${classifier.name === "mock" ? "mock" : cfg.classifyModel}…\x1b[0m`);
    const sources = retrieved.map((r) => ({
      label: lbl(r),
      title: r.section.title,
      md: r.section.md,
    }));
    result = await classifier.classify(question, result, sources);
  }
  const ms = Date.now() - t0;

  console.log(`\n\x1b[1mAnswer\x1b[0m (${result.mode}, confidence: ${result.confidence}):\n`);
  for (const s of result.sentences) {
    const cites = s.citations.map((c) => `\x1b[36m[${c.label}]\x1b[0m`).join(" ");
    const flag = s.ungrounded ? `\x1b[33m[${s.ungrounded}]\x1b[0m` : "";
    console.log(`  ${s.text} ${cites}${flag}`);
  }
  if (result.boundary) console.log(`\n  \x1b[33m⊘ ${result.boundary}\x1b[0m`);
  console.log(`\n\x1b[2m${result.reason}\x1b[0m`);
  console.log(`\x1b[2mSources: ${result.sources} • ${ms}ms\x1b[0m`);
  if (result.usage) {
    const u = result.usage;
    console.log(
      `\x1b[2mTokens: in=${u.inputTokens} out=${u.outputTokens}` +
        (u.cacheReadInputTokens ? ` cacheRead=${u.cacheReadInputTokens}` : "") +
        ` • \x1b[1m\x1b[32m$${u.estimatedCostUsd.toFixed(4)}\x1b[0m\x1b[2m / message (${u.model})\x1b[0m`,
    );
  }

  // Strict-review pass: fact-check each claim against its cited source. Mock
  // answer ⇒ mock reviewer so the offline path stays network-free.
  if (flags["review"]) {
    const reviewer = createReviewer({
      provider: flags["mock"] ? "mock" : cfg.reviewProvider,
      apiKey: cfg.anthropicApiKey,
      model: cfg.reviewModel,
    });
    console.log(`\n\x1b[2mReviewing with ${reviewer.name === "mock" ? "mock" : cfg.reviewModel}…\x1b[0m`);
    const review = await reviewer.review(question, result);
    const mark: Record<ReviewVerdict, string> = {
      supported: "\x1b[32m✓ supported\x1b[0m",
      partial: "\x1b[33m~ partial\x1b[0m",
      unsupported: "\x1b[31m⚠ unsupported\x1b[0m",
    };
    console.log(`\n\x1b[1mReview\x1b[0m (${review.supported}/${review.total} supported):\n`);
    for (const s of review.sentences) {
      const claim = result.sentences[s.index]?.text ?? "(unknown)";
      const note = s.note ? ` \x1b[2m— ${s.note}\x1b[0m` : "";
      console.log(`  ${mark[s.verdict]}  ${claim}${note}`);
    }
    console.log(`\n\x1b[2m${review.summary}\x1b[0m`);
    if (review.usage) {
      console.log(
        `\x1b[2mReview tokens: in=${review.usage.inputTokens} out=${review.usage.outputTokens}` +
          ` • \x1b[1m\x1b[32m$${review.usage.estimatedCostUsd.toFixed(4)}\x1b[0m\x1b[2m (${review.usage.model})\x1b[0m`,
      );
    }
  }
}

function parseFlags(args: string[]): { positionals: string[]; flags: Record<string, string | boolean> } {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positionals.push(a);
  }
  return { positionals, flags };
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positionals, flags } = parseFlags(rest);
  const store = new VaultStore(VAULT_PATH);

  switch (cmd) {
    case "ingest":
      ingestPaths(positionals, store);
      break;
    case "ingest-hps310":
      ingestHps310(store);
      break;
    case "list":
      list(store);
      break;
    case "embed":
      await embedCmd(store, flags);
      break;
    case "ask":
      if (!positionals[0]) return console.error('Usage: ask "<question>" [--notes-only] [--lexical] [--no-rerank] [--no-decompose] [--no-classify] [--review] [--mock] [--topk N]');
      await ask(store, positionals[0], flags);
      break;
    default:
      console.log(
        "Commands: ingest <paths...> | ingest-hps310 | list | embed [--mock] | " +
          'ask "<question>" [--notes-only] [--lexical] [--no-rerank] [--no-decompose] [--no-classify] [--review] [--mock] [--topk N]',
      );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
