/* ============================================================
   API TESTS — black-box HTTP tests against a real server instance.

   server.ts self-starts on import (app.listen at module load), so we
   can't import it cleanly. Instead we spawn it as a child process via
   tsx with:
     - ANSWER_PROVIDER=mock  → deterministic, no network, no API key, no cost
     - PORT=<ephemeral>      → avoid clashing with a dev server on 8787
     - cwd=<temp dir>        → the store persists to <cwd>/data/vault.json,
                               so pointing cwd at a throwaway temp dir keeps
                               these tests fully hermetic; the shared
                               backend/data/vault.json is never touched.
   We poll /api/health until the server (tsx ~1–2s boot) is listening,
   run fetch-based assertions, then kill the child in afterAll.
   ============================================================ */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AnswerResult, VaultFile } from "../src/types.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const BACKEND_DIR = resolve(HERE, "..");
const SERVER_ENTRY = join(BACKEND_DIR, "src", "api", "server.ts");

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;

let child: ChildProcess;
let tmpDir: string;

async function waitForHealth(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`server did not become healthy in ${timeoutMs}ms: ${String(lastErr)}`);
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "notes-api-test-"));
  child = spawn("npx", ["tsx", SERVER_ENTRY], {
    cwd: tmpDir, // isolates data/vault.json to the temp dir
    env: {
      ...process.env,
      ANSWER_PROVIDER: "mock",
      PORT: String(PORT),
      // ensure no stray key flips the provider to anthropic
      ANTHROPIC_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.on("data", (d) => {
    // Surface boot/runtime errors in the test output without failing on noise.
    const s = String(d);
    if (/error/i.test(s)) console.error("[server]", s.trim());
  });
  await waitForHealth(20_000);
}, 30_000);

afterAll(() => {
  if (child && !child.killed) child.kill("SIGKILL");
  if (tmpDir) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

// A 2-CLO file with a unique-ish name so it's easy to identify.
const TWO_CLO_MD = [
  "# Week 4 Banner",
  "",
  "Intro before the CLOs.",
  "",
  "## CLO 1: Serotonin",
  "",
  "Serotonin modulates mood and arousal. It is synthesised from tryptophan.",
  "",
  "## CLO 2: Hippocampus",
  "",
  "The hippocampus consolidates new declarative memories. Damage causes amnesia.",
].join("\n");

describe("API (mock provider, ephemeral port, temp vault)", () => {
  it("GET /api/health is ok and reports the mock provider", async () => {
    const res = await fetch(`${BASE}/api/health`);
    expect(res.ok).toBe(true);
    const body = (await res.json()) as { ok: boolean; provider: string };
    expect(body.ok).toBe(true);
    expect(body.provider).toBe("mock");
  });

  it("POST /api/preview returns the detected split level", async () => {
    const res = await fetch(`${BASE}/api/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: TWO_CLO_MD }),
    });
    expect(res.ok).toBe(true);
    const body = (await res.json()) as {
      detectedLevel: number | null;
      levelsPresent: number[];
      sections: Array<{ cloNum: number | null; title: string }>;
    };
    expect(body.detectedLevel).toBe(2);
    expect(body.levelsPresent).toEqual([1, 2]);
    expect(body.sections.map((s) => s.title)).toEqual(["Serotonin", "Hippocampus"]);
  });

  it("POST /api/ingest builds a 2-section file that then appears in GET /api/vault", async () => {
    const ingestRes = await fetch(`${BASE}/api/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [{ name: "apitest-week4.md", week: 4, content: TWO_CLO_MD }] }),
    });
    expect(ingestRes.ok).toBe(true);
    const ingested = (await ingestRes.json()) as { files: VaultFile[] };
    expect(ingested.files.length).toBe(1);
    const built = ingested.files[0]!;
    expect(built.sections.length).toBe(2);
    expect(built.splitLevel).toBe(2);

    const vaultRes = await fetch(`${BASE}/api/vault`);
    expect(vaultRes.ok).toBe(true);
    const vault = (await vaultRes.json()) as { files: VaultFile[] };
    const found = vault.files.find((f) => f.id === built.id);
    expect(found).toBeDefined();
    expect(found!.sections.length).toBe(2);
  });

  it("POST /api/chat (mock) returns an AnswerResult with verbatim citation offsets", async () => {
    // Look the sections up from the vault so offsets are validated against the
    // authoritative server-side section md.
    const vault = (await (await fetch(`${BASE}/api/vault`)).json()) as { files: VaultFile[] };
    const sectionById = new Map(
      vault.files.flatMap((f) => f.sections.map((s) => [s.id, s] as const)),
    );

    const res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "What does serotonin do?" }),
    });
    expect(res.ok).toBe(true);
    const result = (await res.json()) as AnswerResult;

    expect(Array.isArray(result.sentences)).toBe(true);
    expect(result.sentences.length).toBeGreaterThan(0);

    for (const sentence of result.sentences) {
      expect(sentence.text.length).toBeGreaterThan(0);
      for (const c of sentence.citations) {
        const section = sectionById.get(c.sectionId);
        expect(section).toBeDefined();
        // Offsets must be exact: citedText === md.slice(startChar, endChar).
        expect(c.citedText).toBe(section!.md.slice(c.startChar, c.endChar));
        expect(c.endChar).toBeGreaterThan(c.startChar);
      }
    }
  });

  it("POST /api/chat with no question → 400", async () => {
    const res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it("POST /api/ingest with no files → 400", async () => {
    const res = await fetch(`${BASE}/api/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [] }),
    });
    expect(res.status).toBe(400);
  });

  it("DELETE /api/vault/:id removes a file", async () => {
    // Ingest a throwaway file, then delete it and confirm it's gone.
    const ingestRes = await fetch(`${BASE}/api/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ files: [{ name: "throwaway-delete.md", content: "## CLO 9: Bye\n\nbody" }] }),
    });
    const built = ((await ingestRes.json()) as { files: VaultFile[] }).files[0]!;

    const delRes = await fetch(`${BASE}/api/vault/${encodeURIComponent(built.id)}`, {
      method: "DELETE",
    });
    expect(delRes.ok).toBe(true);
    const delBody = (await delRes.json()) as { removed: boolean };
    expect(delBody.removed).toBe(true);

    const vault = (await (await fetch(`${BASE}/api/vault`)).json()) as { files: VaultFile[] };
    expect(vault.files.find((f) => f.id === built.id)).toBeUndefined();
  });
});
