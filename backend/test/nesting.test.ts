/* ============================================================
   NESTING TESTS — multi-level (nested) splitting.
   Exercises the new splitByLevels tree, buildFile's nested nav +
   flat Section corpus, and previewSplit's tree/sectionCount, plus
   the key invariants: losslessness and sectionId→Section resolution.
   ============================================================ */

import { describe, expect, it } from "vitest";

import { buildFile, previewSplit } from "../src/ingest/chunker.js";
import { splitByLevels, getHeadings, type TreeNode } from "../src/ingest/markdown.js";
import type { NavNode, Section } from "../src/types.js";

// ---------------------------------------------------------------
// Synthetic doc: two H1 banners, H2 "## CLO N:" sections (each with
// a paragraph), and an H3 subsection under one CLO. Mixes:
//  - an H1 with NO intro body (Module A → folder only)
//  - an H1 WITH intro text (Module B → folder + content)
//  - a labelled H2 with both intro text AND an H3 child (Alpha)
//  - a labelled H2 that is a plain leaf (Beta)
//  - an UNLABELLED H2 (Photosynthesis → cloNum null)
// ---------------------------------------------------------------
const MD = [
  "# Module A", // H1 banner, no body of its own
  "",
  "## CLO 1: Alpha",
  "",
  "Alpha body paragraph.",
  "",
  "### Alpha Detail",
  "",
  "Alpha detail body.",
  "",
  "## CLO 2: Beta",
  "",
  "Beta body paragraph.",
  "",
  "# Module B", // H1 banner WITH its own intro text
  "",
  "Module B intro paragraph.",
  "",
  "## Photosynthesis", // unlabelled H2 → cloNum null
  "",
  "Plants convert light to chemical energy.",
].join("\n");

// ---- helpers ----------------------------------------------------

/** Every non-heading, non-blank line of the source (trimmed). */
function contentLines(md: string): string[] {
  const headSet = new Set(getHeadings(md).map((h) => h.text));
  return md
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter((l) => {
      const m = l.match(/^#{1,6}\s+(.+?)\s*#*$/);
      return !(m && headSet.has(m[1]!.trim()));
    });
}

/** All body text from a TreeNode forest plus preMd, concatenated. */
function allBodies(preMd: string, tree: TreeNode[]): string {
  const out: string[] = [preMd];
  const walk = (n: TreeNode): void => {
    out.push(n.body);
    n.children.forEach(walk);
  };
  tree.forEach(walk);
  return out.join("\n");
}

function flattenNav(nav: NavNode[]): NavNode[] {
  const out: NavNode[] = [];
  const walk = (n: NavNode): void => {
    out.push(n);
    n.children.forEach(walk);
  };
  nav.forEach(walk);
  return out;
}

// ---------------------------------------------------------------
// splitByLevels([1,2]) — H1 roots, H2 children, losslessness.
// ---------------------------------------------------------------
describe("splitByLevels([1,2]) — nested tree", () => {
  const { preMd, tree } = splitByLevels(MD, [1, 2]);

  it("tree roots are the H1 headings", () => {
    expect(tree.map((n) => n.title)).toEqual(["Module A", "Module B"]);
    expect(tree.every((n) => n.level === 1)).toBe(true);
  });

  it("each H1's children are its H2 nodes", () => {
    const [a, b] = tree;
    expect(a!.children.map((c) => c.title)).toEqual(["Alpha", "Beta"]);
    expect(a!.children.every((c) => c.level === 2)).toBe(true);
    expect(b!.children.map((c) => c.title)).toEqual(["Photosynthesis"]);
  });

  it("an H2 with no deeper selected heading is a leaf (no children)", () => {
    const beta = tree[0]!.children[1]!;
    expect(beta.title).toBe("Beta");
    expect(beta.children).toEqual([]);
  });

  it("body text lands on the right node (H3 stays inside its H2 body)", () => {
    const alpha = tree[0]!.children[0]!;
    expect(alpha.body).toContain("Alpha body paragraph.");
    // H3 is not a selected level here → it stays as body text of Alpha.
    expect(alpha.body).toContain("### Alpha Detail");
    expect(alpha.body).toContain("Alpha detail body.");

    const moduleB = tree[1]!;
    expect(moduleB.body).toContain("Module B intro paragraph.");
    const moduleA = tree[0]!;
    expect(moduleA.body).toBe(""); // banner with no intro text
  });

  it("is lossless: every non-heading content line lands in some body or preMd", () => {
    const haystack = allBodies(preMd, tree);
    for (const line of contentLines(MD)) {
      expect(haystack).toContain(line);
    }
  });
});

// ---------------------------------------------------------------
// buildFile({levels:[1,2]}) — nav shape + Section corpus.
// ---------------------------------------------------------------
describe("buildFile({levels:[1,2]}) — nav + sections", () => {
  const file = buildFile({ name: "Doc", md: MD, levels: [1, 2] });

  it("splitLevels recorded; deprecated splitLevel mirrors splitLevels[0]", () => {
    expect(file.splitLevels).toEqual([1, 2]);
    expect(file.splitLevel).toBe(1);
  });

  it("nav roots count = H1 count", () => {
    expect(file.nav.length).toBe(2);
    expect(file.nav.map((n) => n.title)).toEqual(["Module A", "Module B"]);
  });

  it("H2 leaves carry a sectionId", () => {
    const [moduleA] = file.nav;
    for (const h2 of moduleA!.children) {
      expect(h2.sectionId).toBeDefined();
    }
  });

  it("an H1 banner with no body is a folder (no sectionId); an H1 with intro text gets a sectionId", () => {
    const moduleA = file.nav[0]!;
    expect(moduleA.children.length).toBeGreaterThan(0);
    expect(moduleA.sectionId).toBeUndefined(); // banner-only → folder

    const moduleB = file.nav[1]!;
    expect(moduleB.sectionId).toBeDefined(); // had intro text → clickable too
    expect(moduleB.children.length).toBeGreaterThan(0); // and still a folder
  });

  it("every nav leaf's sectionId resolves to a real entry in file.sections", () => {
    const byId = new Map<string, Section>(file.sections.map((s) => [s.id, s]));
    for (const node of flattenNav(file.nav)) {
      if (node.sectionId !== undefined) {
        expect(byId.has(node.sectionId)).toBe(true);
      }
    }
  });

  it("file.sections covers all content nodes (Alpha, Beta, Module B intro, Photosynthesis)", () => {
    const titles = file.sections.map((s) => s.title).sort();
    expect(titles).toEqual(["Alpha", "Beta", "Module B", "Photosynthesis"].sort());
    // Section count == number of nav nodes carrying a sectionId.
    const withSection = flattenNav(file.nav).filter((n) => n.sectionId !== undefined).length;
    expect(file.sections.length).toBe(withSection);
  });
});

// ---------------------------------------------------------------
// buildFile({levels:[1,2,3]}) — deeper nesting, clickable folders.
// ---------------------------------------------------------------
describe("buildFile({levels:[1,2,3]}) — deeper nesting", () => {
  const file = buildFile({ name: "Doc", md: MD, levels: [1, 2, 3] });

  it("an H2 with both intro text AND H3 children gets BOTH a sectionId and non-empty children", () => {
    const moduleA = file.nav[0]!;
    const alpha = moduleA.children.find((c) => c.title === "Alpha")!;
    expect(alpha.sectionId).toBeDefined(); // clickable (has its own intro body)
    expect(alpha.children.length).toBeGreaterThan(0); // folder (has H3)
    expect(alpha.children.map((c) => c.title)).toEqual(["Alpha Detail"]);
  });

  it("H3 nodes are leaves with sectionIds", () => {
    const alpha = file.nav[0]!.children.find((c) => c.title === "Alpha")!;
    const detail = alpha.children[0]!;
    expect(detail.level).toBe(3);
    expect(detail.children).toEqual([]);
    expect(detail.sectionId).toBeDefined();
  });

  it("every nav leaf's sectionId resolves to a real Section", () => {
    const byId = new Map<string, Section>(file.sections.map((s) => [s.id, s]));
    for (const node of flattenNav(file.nav)) {
      if (node.sectionId !== undefined) expect(byId.has(node.sectionId)).toBe(true);
    }
    // Alpha's body and Alpha Detail's body must be distinct sections.
    const alphaSec = file.sections.find((s) => s.title === "Alpha")!;
    const detailSec = file.sections.find((s) => s.title === "Alpha Detail")!;
    expect(alphaSec.md).toContain("Alpha body paragraph.");
    expect(alphaSec.md).not.toContain("Alpha detail body.");
    expect(detailSec.md).toContain("Alpha detail body.");
  });
});

// ---------------------------------------------------------------
// buildFile({}) — auto/default: flat, backward-compatible.
// ---------------------------------------------------------------
describe("buildFile({}) — auto-detect default is flat", () => {
  const file = buildFile({ name: "Doc", md: MD });

  it("picks a single level and all nav roots are leaves (every root has a sectionId, no children)", () => {
    expect(file.splitLevels.length).toBe(1);
    expect(file.splitLevel).toBe(2); // CLO level auto-detected
    expect(file.nav.length).toBeGreaterThan(0);
    for (const root of file.nav) {
      expect(root.sectionId).toBeDefined();
      expect(root.children).toEqual([]);
    }
  });

  it("sections == nav roots (flat corpus)", () => {
    expect(file.sections.length).toBe(file.nav.length);
  });
});

// ---------------------------------------------------------------
// Skipped level [1,3] — H2 not selected.
// ---------------------------------------------------------------
describe("buildFile({levels:[1,3]}) — skipped H2 level", () => {
  const { preMd, tree } = splitByLevels(MD, [1, 3]);
  const file = buildFile({ name: "Doc", md: MD, levels: [1, 3] });

  it("H2 headings stay as body text inside their H1 parent", () => {
    const moduleA = tree[0]!;
    expect(moduleA.body).toContain("## CLO 1: Alpha");
    const moduleB = tree[1]!;
    expect(moduleB.body).toContain("## Photosynthesis");
  });

  it("H3s nest directly under their H1 (skipping the unselected H2)", () => {
    const moduleA = tree[0]!;
    expect(moduleA.children.map((c) => c.title)).toEqual(["Alpha Detail"]);
    expect(moduleA.children[0]!.level).toBe(3);
  });

  it("nav mirrors the skip: H3 is a direct child of the H1 node", () => {
    const moduleA = file.nav[0]!;
    const detail = moduleA.children.find((c) => c.title === "Alpha Detail");
    expect(detail).toBeDefined();
    expect(detail!.level).toBe(3);
  });

  it("is lossless even with a skipped level", () => {
    const haystack = allBodies(preMd, tree);
    for (const line of contentLines(MD)) {
      expect(haystack).toContain(line);
    }
  });
});

// ---------------------------------------------------------------
// Unlabelled headings → cloNum null, labels still assigned.
// ---------------------------------------------------------------
describe("unlabelled headings", () => {
  it("`## Photosynthesis` → cloNum null but a label is still assigned", () => {
    const file = buildFile({ name: "Doc", md: MD, levels: [1, 2] });
    const photo = file.sections.find((s) => s.title === "Photosynthesis")!;
    expect(photo.cloNum).toBeNull();
    expect(photo.label.length).toBeGreaterThan(0); // index fallback label
    expect(photo.label).toMatch(/^§\d+$/); // positional marker, not a CLO

    // The nav node for an unlabelled heading falls back to its title as label.
    const photoNav = flattenNav(file.nav).find((n) => n.title === "Photosynthesis")!;
    expect(photoNav.cloNum).toBeNull();
    expect(photoNav.label).toBe("Photosynthesis");

    // Labelled CLOs keep their CLO-derived label.
    const alpha = file.sections.find((s) => s.title === "Alpha")!;
    expect(alpha.cloNum).toBe(1);
    expect(alpha.label).toBe("C1");
  });
});

// ---------------------------------------------------------------
// previewSplit([1,2]) matches buildFile's nav + sectionCount.
// ---------------------------------------------------------------
describe("previewSplit([1,2]) — matches buildFile", () => {
  const preview = previewSplit(MD, [1, 2]);
  const file = buildFile({ name: "Doc", md: MD, levels: [1, 2] });

  it("reports levelsPresent and detectedLevel", () => {
    expect(preview.levelsPresent).toEqual([1, 2, 3]);
    expect(preview.detectedLevel).toBe(2); // CLO level
    expect(preview.selectedLevels).toEqual([1, 2]);
  });

  it("sectionCount equals buildFile's section count", () => {
    expect(preview.sectionCount).toBe(file.sections.length);
  });

  it("tree shape matches buildFile's nav (titles, levels, sectionId presence, children)", () => {
    const sameShape = (a: NavNode, b: NavNode): void => {
      expect(a.title).toBe(b.title);
      expect(a.level).toBe(b.level);
      expect(a.cloNum).toBe(b.cloNum);
      expect(a.label).toBe(b.label);
      expect(a.sectionId !== undefined).toBe(b.sectionId !== undefined);
      expect(a.children.length).toBe(b.children.length);
      a.children.forEach((child, i) => sameShape(child, b.children[i]!));
    };
    expect(preview.tree.length).toBe(file.nav.length);
    preview.tree.forEach((node, i) => sameShape(node, file.nav[i]!));
  });
});
