/* ============================================================
   API — thin fetch helpers over the backend at /api/*.
   In dev, Vite proxies /api → http://localhost:8787 (see
   vite.config.js), so relative URLs work everywhere.

   Response shapes (from backend/src/types.ts):
     getVault()             -> { files: VaultFile[] }
     ingest(files)          -> { files: VaultFile[] }
     preview(content,levels)-> SplitPreview { levelsPresent, detectedLevel,
                               selectedLevels, tree, sectionCount }
     health()               -> { ok, provider, model, files }
     removeFile(id)         -> { removed: boolean }
     chat({...})            -> AnswerResult
   ============================================================ */

const JSON_HEADERS = { "Content-Type": "application/json" };

async function request(url, opts) {
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    throw new Error("Network error — is the backend running on :8787? (" + e.message + ")");
  }
  let body = null;
  const text = await res.text();
  if (text) {
    try { body = JSON.parse(text); } catch (e) { body = { error: text }; }
  }
  if (!res.ok) {
    const msg = (body && body.error) || (res.status + " " + res.statusText);
    throw new Error(msg);
  }
  return body;
}

/** GET /api/vault -> VaultFile[] */
export async function getVault() {
  const data = await request("/api/vault", { method: "GET" });
  return (data && data.files) || [];
}

/** POST /api/ingest. files: [{ name, week?, levels?:number[], content }] -> VaultFile[] */
export async function ingest(files) {
  const data = await request("/api/ingest", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ files }),
  });
  return (data && data.files) || [];
}

/** POST /api/preview -> SplitPreview { levelsPresent, detectedLevel, selectedLevels, tree, sectionCount } */
export async function preview(content, levels) {
  const body = Array.isArray(levels) && levels.length ? { content, levels } : { content };
  return request("/api/preview", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

/** GET /api/health -> { ok, provider, model, files } */
export async function health() {
  return request("/api/health", { method: "GET" });
}

/** DELETE /api/vault/:id -> { removed } */
export async function removeFile(id) {
  return request("/api/vault/" + encodeURIComponent(id), { method: "DELETE" });
}

/** POST /api/chat -> AnswerResult */
export async function chat({ question, fileIds, mode, review, history }) {
  const payload = { question };
  if (fileIds && fileIds.length) payload.fileIds = fileIds;
  if (mode) payload.mode = mode;
  if (review) payload.review = true;
  if (history && history.length) payload.history = history;
  return request("/api/chat", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
}
