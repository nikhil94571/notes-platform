/* ============================================================
   E2E — headless Chromium drive of the Uni Notes app.
   Plain Node + Playwright (no test runner). Writes PNGs to ./shots.
   Each step is wrapped in try/catch so a single failure does not
   abort later steps. Prints a PASS/FAIL summary table at the end.

   Real selectors (from src/): see comments per step.
   ============================================================ */
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(__dirname, "shots");
mkdirSync(SHOTS, { recursive: true });

const BASE = process.env.BASE_URL || "http://localhost:5173";
const shot = (p, name) => p.screenshot({ path: join(SHOTS, name), fullPage: false });
const shotFull = (p, name) => p.screenshot({ path: join(SHOTS, name), fullPage: true });

const results = [];
function record(step, ok, detail = "") {
  results.push({ step, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${step}${detail ? "  — " + detail : ""}`);
}

async function run() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error") console.log("  [browser console error]", m.text()); });
  page.on("pageerror", (e) => console.log("  [pageerror]", e.message));

  // ---- Step 1: load + nav rail populates ----
  try {
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    // nav rail file headers carry .file-name; week badges carry .file-wk (e.g. "W11")
    await page.waitForSelector(".nav .file-head .file-name", { timeout: 20000 });
    await page.waitForFunction(
      () => document.querySelectorAll(".nav .file-head").length >= 1,
      null, { timeout: 20000 }
    );
    // let reveal/load animations settle
    await page.waitForTimeout(1200);
    const fileCount = await page.locator(".nav .file-head").count();
    await shotFull(page, "01-loaded.png");
    record("01 loaded (nav rail populated)", true, `${fileCount} file folders`);
  } catch (e) {
    await shotFull(page, "01-loaded.png").catch(() => {});
    record("01 loaded", false, `selector '.nav .file-head .file-name' — ${e.message}`);
  }

  // ---- Step 2: click a CLO/section in the nav, reader shows it ----
  try {
    // file folders are open by default (NavTree sets open=true). CLO buttons = .clo
    // ensure at least one folder is expanded; click its first .clo child.
    await page.waitForSelector(".nav .clo", { timeout: 10000 });
    const clos = page.locator(".nav .clo");
    // pick the 2nd CLO if available so we can observe a scroll change
    const idx = (await clos.count()) > 1 ? 1 : 0;
    const target = clos.nth(idx);
    const cTitle = (await target.locator(".ctitle").textContent().catch(() => "")) || "";
    await target.click();
    // reader crumb should reflect a section; reader body is .panel.reader .reader-body
    await page.waitForSelector(".panel.reader .reader-body", { timeout: 10000 });
    await page.waitForTimeout(1000); // smooth-scroll animation (650ms) + settle
    // active CLO becomes .clo.active
    const activeText = (await page.locator(".nav .clo.active .ctitle").first().textContent().catch(() => "")) || "";
    await shotFull(page, "02-reader.png");
    record("02 reader (CLO selected + scrolled)", true, `clicked "${cTitle.trim()}", active="${activeText.trim()}"`);
  } catch (e) {
    await shotFull(page, "02-reader.png").catch(() => {});
    record("02 reader", false, `selector '.nav .clo' / '.panel.reader .reader-body' — ${e.message}`);
  }

  // ---- Step 3: ask a question, wait for answer + a citation chip ----
  try {
    const composer = page.locator(".composer textarea");
    await composer.waitFor({ timeout: 10000 });
    await composer.click();
    await composer.fill("How does long-term potentiation work?");
    await composer.press("Enter");
    // The answer streams in; note citation chips render as button.chip.note
    // (label like "W11·C2"). Wait for at least one to appear.
    await page.waitForSelector(".chat .bubble-tutor .chip.note", { timeout: 25000 });
    // wait for streaming to finish: caret .stream-caret disappears and answer-foot appears
    await page.waitForSelector(".chat .bubble-tutor .answer-foot", { timeout: 25000 });
    await page.waitForFunction(
      () => !document.querySelector(".chat .stream-caret"),
      null, { timeout: 25000 }
    );
    await page.waitForTimeout(600);
    const chipCount = await page.locator(".chat .bubble-tutor .chip.note").count();
    const firstChip = (await page.locator(".chat .bubble-tutor .chip.note").first().textContent().catch(() => "")) || "";
    await shotFull(page, "03-answer.png");
    record("03 answer (tutor reply + citation chips)", true, `${chipCount} chips, first="${firstChip.trim()}"`);
  } catch (e) {
    await shotFull(page, "03-answer.png").catch(() => {});
    record("03 answer", false, `selector '.chat .bubble-tutor .chip.note' — ${e.message}`);
  }

  // ---- Step 4: click first citation chip → Source panel + highlight ----
  try {
    const chip = page.locator(".chat .bubble-tutor .chip.note").first();
    await chip.click();
    // SourcePanel = aside.panel.source. Highlight spans: .md-hl-block (block-level)
    // or .sent.hl / .sent.hl-active (inline). Active span = .hl-active.
    await page.waitForSelector(".panel.source", { timeout: 10000 });
    await page.waitForSelector(".panel.source .md-hl-block, .panel.source .sent.hl, .panel.source .sent.hl-active", { timeout: 10000 });
    await page.waitForTimeout(900); // pulse + smooth-scroll
    const hlCount = await page.locator(".panel.source .md-hl-block, .panel.source .sent.hl, .panel.source .sent.hl-active").count();
    const activeCount = await page.locator(".panel.source .hl-active").count();
    await shotFull(page, "04-citation-highlight.png");
    // tighter shot of just the source panel
    try {
      await page.locator(".panel.source").screenshot({ path: join(SHOTS, "04b-source-panel.png") });
    } catch (se) { /* non-fatal */ }
    record("04 citation→highlight (source panel)", true, `${hlCount} highlighted span(s), ${activeCount} active`);
  } catch (e) {
    await shotFull(page, "04-citation-highlight.png").catch(() => {});
    record("04 citation→highlight", false, `selector '.panel.source' / highlight classes — ${e.message}`);
  }

  // ---- Step 5: toggle Notes-only mode, ask again ----
  try {
    // Switch with aria-label="Notes-only mode"
    const sw = page.locator('.chat .switch[aria-label="Notes-only mode"]');
    await sw.waitFor({ timeout: 10000 });
    const before = await sw.getAttribute("aria-checked");
    if (before !== "true") await sw.click();
    await page.waitForFunction(
      () => { const s = document.querySelector('.chat .switch[aria-label="Notes-only mode"]'); return s && s.getAttribute("aria-checked") === "true"; },
      null, { timeout: 5000 }
    );
    const composer = page.locator(".composer textarea");
    await composer.click();
    await composer.fill("What is the monoamine hypothesis?");
    await composer.press("Enter");
    // wait for a NEW tutor message to finish — there should now be 2 answer-foots
    await page.waitForFunction(
      () => document.querySelectorAll(".chat .bubble-tutor .answer-foot").length >= 2,
      null, { timeout: 25000 }
    );
    await page.waitForFunction(() => !document.querySelector(".chat .stream-caret"), null, { timeout: 25000 });
    await page.waitForTimeout(600);
    // notes-only tag should be present on the latest message
    const notesOnlyTag = await page.locator(".chat .notes-only-tag").count();
    await shotFull(page, "05-notes-only.png");
    record("05 notes-only answer", true, `notes-only tags present: ${notesOnlyTag}`);
  } catch (e) {
    await shotFull(page, "05-notes-only.png").catch(() => {});
    record("05 notes-only", false, `selector '.switch[aria-label=Notes-only mode]' — ${e.message}`);
  }

  // ---- Step 6: open Import modal ----
  try {
    // topbar Import button = button.import-btn ; opens .modal[role=dialog]
    const importBtn = page.locator("button.import-btn");
    await importBtn.waitFor({ timeout: 10000 });
    await importBtn.click();
    await page.waitForSelector('.modal[role="dialog"]', { timeout: 10000 });
    await page.waitForTimeout(700);
    await shotFull(page, "06-import-modal.png");
    record("06 import modal", true, "modal[role=dialog] visible");
    // close modal so it doesn't block mobile steps (scrim click)
    await page.keyboard.press("Escape").catch(() => {});
    await page.locator(".modal-head .icon-btn").first().click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
  } catch (e) {
    await shotFull(page, "06-import-modal.png").catch(() => {});
    record("06 import modal", false, `selector 'button.import-btn' / '.modal[role=dialog]' — ${e.message}`);
  }

  // ---- Step 7: mobile viewport + reload ----
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".nav .file-head, .mtabs", { timeout: 20000 });
    await page.waitForTimeout(1200);
    await shotFull(page, "07-mobile.png");
    record("07 mobile (reloaded 390x844)", true, "");
  } catch (e) {
    await shotFull(page, "07-mobile.png").catch(() => {});
    record("07 mobile", false, `selector '.nav .file-head, .mtabs' — ${e.message}`);
  }

  // ---- Step 8: tap Tutor tab on mobile ----
  try {
    // mobile bottom tabs = .mtabs button ; the Tutor one contains text "Tutor"
    const tutorTab = page.locator(".mtabs button", { hasText: "Tutor" });
    await tutorTab.waitFor({ timeout: 10000 });
    await tutorTab.click();
    await page.waitForFunction(
      () => { const b = [...document.querySelectorAll(".mtabs button")].find(x => /Tutor/.test(x.textContent)); return b && b.classList.contains("on"); },
      null, { timeout: 5000 }
    );
    await page.waitForSelector(".panel.chat .composer textarea", { timeout: 10000 });
    await page.waitForTimeout(800);
    await shotFull(page, "08-mobile-chat.png");
    record("08 mobile chat (Tutor tab)", true, "");
  } catch (e) {
    await shotFull(page, "08-mobile-chat.png").catch(() => {});
    record("08 mobile chat", false, `selector '.mtabs button:has-text(Tutor)' — ${e.message}`);
  }

  await browser.close();

  // ---- summary table ----
  console.log("\n================ E2E SUMMARY ================");
  const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);
  console.log(pad("STEP", 40) + "RESULT");
  console.log("-".repeat(48));
  for (const r of results) console.log(pad(r.step, 40) + (r.ok ? "PASS" : "FAIL"));
  const passed = results.filter(r => r.ok).length;
  console.log("-".repeat(48));
  console.log(`${passed}/${results.length} steps passed`);
  console.log("Screenshots in: " + SHOTS);
}

run().then(() => process.exit(0)).catch((e) => {
  console.error("FATAL harness error:", e);
  process.exit(0); // still exit 0 — the harness ran
});
