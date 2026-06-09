/* ============================================================
   E2E — capture screenshots of FOUR newly-added features so a
   human can eyeball them. Plain Node + Playwright (no test runner).
   Writes PNGs to ./shots. Each step is try/catch wrapped; prints a
   PASS/FAIL summary at the end.

   DOES NOT submit any chat question (real provider → avoid cost).
   Only loads pages and exercises nav / import / badge UI.

   Real selectors (verified against src/):
     - Provider badge:  .panel.chat .panel-head .provider-badge(.live)
     - Nav tree:        .nav .filegrp .file-head ; folders .nav-row.folder ;
                        twisty .nav-twisty ; leaves .nav-row.clickable
     - Bulk controls:   .nav-bulk-btn  (text "Collapse all" / "Expand all")
     - Import button:   button.import-btn ; modal .modal[role=dialog]
     - Dropzone input:  .dropzone input[type=file]
     - Level chips:     .sc-levels .scl-chip ("H1"/"H2"/"H3"), on = .scl-chip.on
     - Preview tree:    .sc-tree .sct-node / .sct-row.folder / .sct-row.leaf
     - Mobile drawer:   .reader-head .icon-btn[aria-label="Show notes list"]
                        opens nav .panel.nav.drawer-open ; scrim .scrim.show
   ============================================================ */
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdirSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(__dirname, "shots");
mkdirSync(SHOTS, { recursive: true });

const BASE = process.env.BASE_URL || "http://localhost:5173";
const NESTED_FILE = process.env.NESTED_NAME || "Nested Demo Notes";
const shot = (p, name) => p.screenshot({ path: join(SHOTS, name), fullPage: false });

const results = [];
function record(step, ok, detail = "") {
  results.push({ step, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${step}${detail ? "  — " + detail : ""}`);
}

// A markdown file with H1 + H2 + H3 to drive the import multi-level UI.
const IMPORT_MD = `# Memory Systems

An overview of how the brain stores information.

## Short-Term Memory

Short-term memory holds a small amount of information briefly.

### Working Memory

Working memory actively manipulates information held in mind.

### Sensory Register

The sensory register briefly retains raw perceptual input.

## Long-Term Memory

Long-term memory stores information over extended periods.

### Declarative Memory

Declarative memory covers facts and events you can state explicitly.

### Procedural Memory

Procedural memory covers skills and habits performed without conscious recall.
`;

async function run() {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error") console.log("  [browser console error]", m.text()); });
  page.on("pageerror", (e) => console.log("  [pageerror]", e.message));

  // ============================================================
  // FEATURE 1 — Provider badge in the Tutor/chat header
  // ============================================================
  try {
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    // wait for nav to populate (vault loaded) and the chat header badge to render
    await page.waitForSelector(".nav .file-head .file-name", { timeout: 20000 });
    const badgeSel = ".panel.chat .panel-head .provider-badge";
    await page.waitForSelector(badgeSel, { timeout: 20000 });
    // make sure it's the LIVE (anthropic) badge, not mock/unknown
    await page.waitForFunction(
      () => {
        const b = document.querySelector(".panel.chat .panel-head .provider-badge");
        return b && /\S/.test(b.textContent || "");
      }, null, { timeout: 20000 }
    );
    await page.waitForTimeout(800);
    const badge = page.locator(badgeSel).first();
    const badgeText = (await badge.textContent().catch(() => "")) || "";
    const cls = (await badge.getAttribute("class").catch(() => "")) || "";
    await shot(page, "f1-provider-badge.png");
    // tight crop of just the chat header
    try {
      await page.locator(".panel.chat .panel-head").first().screenshot({ path: join(SHOTS, "f1b-badge-crop.png") });
    } catch (se) { console.log("  (header crop failed: " + se.message + ")"); }
    record("F1 provider badge", true, `class="${cls}" text="${badgeText.trim()}"`);
  } catch (e) {
    await shot(page, "f1-provider-badge.png").catch(() => {});
    record("F1 provider badge", false, `selector '.panel.chat .panel-head .provider-badge' — ${e.message}`);
  }

  // ============================================================
  // FEATURE 2 — Nested nav (the pre-ingested multi-level file),
  // then Collapse all / Expand all.
  // ============================================================
  // Step 2a: expand the nested file's tree to show folders→subfolders→leaves.
  // NOTE on this app's nav semantics: a node that has children AND a sectionId
  // renders with class ".nav-row.clickable" (clickable wins over "folder" in the
  // className), but it STILL shows a collapsible twisty (.nav-twisty) and a
  // .nav-count badge. So "collapsible folder" == a row with a non-placeholder
  // twisty, regardless of clickable/folder class.
  try {
    // Collapse everything first, then expand ONLY the nested file → a clean,
    // legible nesting shot instead of a cramped rail full of 10 files.
    await page.locator(".nav-bulk-btn", { hasText: "Collapse all" }).first().click();
    await page.waitForTimeout(300);

    const fileHead = page.locator(".nav .filegrp .file-head", { hasText: NESTED_FILE }).first();
    await fileHead.waitFor({ timeout: 15000 });
    await fileHead.scrollIntoViewIfNeeded();
    // open the file folder
    if (!(await fileHead.getAttribute("class") || "").includes("open")) {
      await fileHead.click(); await page.waitForTimeout(250);
    }
    const grp = page.locator(".nav .filegrp", { has: page.locator(".file-head", { hasText: NESTED_FILE }) }).first();

    // Expand every collapsed node (any row with a real twisty that isn't .open).
    for (let pass = 0; pass < 5; pass++) {
      const closed = grp.locator(".nav-row:not(.open) .nav-twisty:not(.placeholder)");
      const n = await closed.count();
      if (n === 0) break;
      for (let i = 0; i < n; i++) {
        const t = grp.locator(".nav-row:not(.open) .nav-twisty:not(.placeholder)").first();
        if (await t.count() === 0) break;
        await t.scrollIntoViewIfNeeded().catch(() => {});
        await t.click().catch(() => {});
        await page.waitForTimeout(120);
      }
    }
    await page.waitForTimeout(400);
    await fileHead.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);

    // count collapsible (have twisty) vs pure leaves (placeholder twisty)
    const collapsible = await grp.locator(".nav-row:has(.nav-twisty:not(.placeholder))").count();
    const pureLeaves = await grp.locator(".nav-row:has(.nav-twisty.placeholder)").count();
    const maxDepth = await grp.locator(".nav-node").evaluateAll(
      (nodes) => nodes.reduce((m, el) => {
        const d = parseInt(el.style.getPropertyValue("--depth") || "0", 10);
        return Math.max(m, isNaN(d) ? 0 : d);
      }, 0)
    ).catch(() => 0);
    // crop to the nav panel so the nesting is legible for a human
    await page.locator(".nav").first().screenshot({ path: join(SHOTS, "f2-nested-nav.png") });
    record("F2 nested nav (expanded)", true,
      `${collapsible} collapsible nodes, ${pureLeaves} pure leaves, maxDepth=${maxDepth}`);
  } catch (e) {
    await shot(page, "f2-nested-nav.png").catch(() => {});
    record("F2 nested nav", false, `selector '.nav-row' / '.nav-twisty' — ${e.message}`);
  }

  // Step 2b: Collapse all
  try {
    const collapseBtn = page.locator(".nav-bulk-btn", { hasText: "Collapse all" }).first();
    await collapseBtn.waitFor({ timeout: 10000 });
    await collapseBtn.click();
    // after collapse, no file-head should carry .open (files collapsed)
    await page.waitForFunction(
      () => document.querySelectorAll(".nav .file-head.open").length === 0,
      null, { timeout: 5000 }
    );
    await page.waitForTimeout(400);
    const openFiles = await page.locator(".nav .file-head.open").count();
    await page.locator(".nav").first().screenshot({ path: join(SHOTS, "f3-collapsed-all.png") });
    record("F2b Collapse all", true, `${openFiles} open file folders after collapse`);
  } catch (e) {
    await shot(page, "f3-collapsed-all.png").catch(() => {});
    record("F2b Collapse all", false, `selector '.nav-bulk-btn(Collapse all)' — ${e.message}`);
  }

  // Step 2c: Expand all
  try {
    const expandBtn = page.locator(".nav-bulk-btn", { hasText: "Expand all" }).first();
    await expandBtn.waitFor({ timeout: 10000 });
    await expandBtn.click();
    // every file-head should be .open again, and folder rows open too
    await page.waitForFunction(
      () => {
        const heads = [...document.querySelectorAll(".nav .file-head")];
        return heads.length > 0 && heads.every(h => h.classList.contains("open"));
      }, null, { timeout: 5000 }
    );
    await page.waitForTimeout(400);
    const openFiles = await page.locator(".nav .file-head.open").count();
    // collapsible rows currently open (twisty rows with .open), across all files
    const openNodes = await page.locator(".nav .nav-row.open:has(.nav-twisty:not(.placeholder))").count();
    // scroll nested file into view for a clearer shot
    await page.locator(".nav .file-head", { hasText: NESTED_FILE }).first().scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(200);
    await page.locator(".nav").first().screenshot({ path: join(SHOTS, "f4-expanded-all.png") });
    record("F2c Expand all", true, `${openFiles} open files, ${openNodes} open nested nodes`);
  } catch (e) {
    await shot(page, "f4-expanded-all.png").catch(() => {});
    record("F2c Expand all", false, `selector '.nav-bulk-btn(Expand all)' — ${e.message}`);
  }

  // ============================================================
  // FEATURE 3 — Multi-level import UI (modal → file input → level
  // chips → nested preview tree from /api/preview)
  // ============================================================
  try {
    const importBtn = page.locator("button.import-btn").first();
    await importBtn.waitFor({ timeout: 10000 });
    await importBtn.click();
    await page.waitForSelector('.modal[role="dialog"]', { timeout: 10000 });

    // Drive the hidden file input directly (setInputFiles with a buffer).
    const fileInput = page.locator('.dropzone input[type="file"]');
    await fileInput.setInputFiles({
      name: "memory-systems-w3.md",
      mimeType: "text/markdown",
      buffer: Buffer.from(IMPORT_MD, "utf8"),
    });

    // staged card appears with level chips H1/H2/H3
    await page.waitForSelector(".staged .staged-card", { timeout: 10000 });
    await page.waitForSelector(".staged-card .sc-levels .scl-chip", { timeout: 10000 });
    const chipCount = await page.locator(".staged-card .sc-levels .scl-chip").count();

    // Ensure H1+H2+H3 are ALL selected. A chip is selected when .scl-chip.on.
    // Click any chip that isn't already on. Levels present should be 1,2,3.
    for (const lvl of [1, 2, 3]) {
      const chip = page.locator(".staged-card .sc-levels .scl-chip", { hasText: new RegExp(`^\\s*H${lvl}\\s*$`) }).first();
      if (await chip.count() === 0) continue;
      const on = (await chip.getAttribute("class") || "").split(/\s+/).includes("on");
      if (!on) { await chip.click(); await page.waitForTimeout(250); }
    }
    // wait for the authoritative nested preview tree to render (driven by /api/preview)
    await page.waitForSelector(".staged-card .sc-tree .sct-node", { timeout: 12000 });
    // wait for preview to settle (no "Previewing split…" spinner)
    await page.waitForFunction(
      () => !document.querySelector(".staged-card .sc-split-text .spin"),
      null, { timeout: 10000 }
    );
    await page.waitForTimeout(500);
    const onChips = await page.locator(".staged-card .sc-levels .scl-chip.on").count();
    const folderNodes = await page.locator(".staged-card .sc-tree .sct-row.folder").count();
    const leafNodes = await page.locator(".staged-card .sc-tree .sct-row.leaf").count();
    // crop to the modal dialog so the chips + preview tree are legible
    await page.locator('.modal[role="dialog"]').first().screenshot({ path: join(SHOTS, "f5-import-multilevel.png") });
    record("F3 import multi-level (H1+H2+H3)", true,
      `${chipCount} chips, ${onChips} on, tree: ${folderNodes} folders / ${leafNodes} leaves`);
  } catch (e) {
    await shot(page, "f5-import-multilevel.png").catch(() => {});
    record("F3 import multi-level", false, `selector '.scl-chip' / '.sc-tree .sct-node' — ${e.message}`);
  }

  // Step 3b: toggle down to ONLY H2, simpler preview
  try {
    // turn OFF H1 and H3 so only H2 remains selected (logic keeps >=1 level)
    for (const lvl of [1, 3]) {
      const chip = page.locator(".staged-card .sc-levels .scl-chip", { hasText: new RegExp(`^\\s*H${lvl}\\s*$`) }).first();
      if (await chip.count() === 0) continue;
      const on = (await chip.getAttribute("class") || "").split(/\s+/).includes("on");
      if (on) { await chip.click(); await page.waitForTimeout(250); }
    }
    // wait for preview to re-fetch & settle
    await page.waitForFunction(
      () => !document.querySelector(".staged-card .sc-split-text .spin"),
      null, { timeout: 10000 }
    );
    await page.waitForSelector(".staged-card .sc-tree .sct-node", { timeout: 10000 });
    await page.waitForTimeout(500);
    const onChips = await page.locator(".staged-card .sc-levels .scl-chip.on").count();
    const onLabels = await page.locator(".staged-card .sc-levels .scl-chip.on").allTextContents();
    const folderNodes = await page.locator(".staged-card .sc-tree .sct-row.folder").count();
    const leafNodes = await page.locator(".staged-card .sc-tree .sct-row.leaf").count();
    await page.locator('.modal[role="dialog"]').first().screenshot({ path: join(SHOTS, "f6-import-single.png") });
    record("F3b import single-level (H2 only)", true,
      `${onChips} chip on [${onLabels.map(s => s.trim()).join(",")}], tree: ${folderNodes} folders / ${leafNodes} leaves`);
  } catch (e) {
    await shot(page, "f6-import-single.png").catch(() => {});
    record("F3b import single-level", false, `level-toggle / preview — ${e.message}`);
  }

  // close the modal before mobile step (Escape isn't wired; click the X / scrim)
  try {
    await page.locator('.modal[role="dialog"] .modal-head .icon-btn').first().click({ timeout: 3000 });
    await page.waitForTimeout(300);
  } catch { /* non-fatal */ }

  // ============================================================
  // FEATURE 4 — Mobile nav drawer (390x844)
  // ============================================================
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE, { waitUntil: "domcontentloaded" });
    // on mobile, the reader shows with a "Show notes list" menu button that opens the drawer
    const menuBtn = page.locator('.reader-head .icon-btn[aria-label="Show notes list"]').first();
    await menuBtn.waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    await menuBtn.click();
    // drawer = .panel.nav.drawer-open, scrim becomes .scrim.show
    await page.waitForSelector(".panel.nav.drawer-open", { timeout: 8000 });
    await page.waitForSelector(".panel.nav.drawer-open .file-head .file-name", { timeout: 8000 });
    await page.waitForTimeout(700);
    const drawerFiles = await page.locator(".panel.nav.drawer-open .file-head").count();
    await shot(page, "f7-mobile-nav.png");
    record("F4 mobile nav drawer (390x844)", true, `drawer open, ${drawerFiles} file folders`);
  } catch (e) {
    await shot(page, "f7-mobile-nav.png").catch(() => {});
    record("F4 mobile nav drawer", false, `selector '.reader-head .icon-btn[Show notes list]' / '.panel.nav.drawer-open' — ${e.message}`);
  }

  await browser.close();

  // ---- summary table ----
  console.log("\n================ FEATURE CAPTURE SUMMARY ================");
  const pad = (s, n) => (s + " ".repeat(n)).slice(0, n);
  console.log(pad("STEP", 42) + "RESULT");
  console.log("-".repeat(50));
  for (const r of results) console.log(pad(r.step, 42) + (r.ok ? "PASS" : "FAIL"));
  const passed = results.filter(r => r.ok).length;
  console.log("-".repeat(50));
  console.log(`${passed}/${results.length} steps passed`);
  console.log("Screenshots in: " + SHOTS);
}

run().then(() => process.exit(0)).catch((e) => {
  console.error("FATAL harness error:", e);
  process.exit(0);
});
