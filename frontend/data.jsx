/* ============================================================
   DATA — seed vault as raw .md files (file = folder),
   CLOs are auto-extracted from "CLO N" headings inside.
   Citations carry the exact quote text to highlight.
   ============================================================ */

// each entry is ONE imported markdown file; CLOs are extracted from it
const SEED_FILES = [
  {
    id: "f_cortex", name: "Early Visual Cortex", week: 2,
    md: `# CLO 9: Retinotopic mapping in early visual cortex

Early visual cortex preserves the spatial arrangement of the retina in an orderly map known as a **retinotopic map**. Adjacent points on the retina project to adjacent points in V1, though the central fovea is massively over-represented.

## Cortical magnification

This over-representation of the fovea is called *cortical magnification*, and it explains why acuity is highest at the point of fixation.

# CLO 10: Receptive fields and centre–surround organisation

A **receptive field** is the region of the visual field in which a stimulus will alter the firing of a given neuron. Retinal ganglion cells have a concentric centre–surround structure, so they respond most strongly to local differences in luminance.

Two complementary cell types do this work:

- **Centre-ON** cells fire to light falling on the centre
    - The surround *suppresses* the response
    - Net effect: the cell signals local contrast
- **Centre-OFF** cells show the opposite pattern
    - Inhibited by central light
    - Excited by central darkness

Because the surround suppresses the centre, uniform illumination produces little response, and the system effectively encodes edges rather than absolute brightness.`,
  },
  {
    id: "f_modular", name: "Modular Vision", week: 4,
    md: `# CLO 17: Functional modularisation and the binding problem

The visual system does not process a scene as a single, undifferentiated image. Instead, distinct attributes — colour, motion, orientation, and depth — are extracted by anatomically and functionally specialised modules. This organising principle is known as **functional modularisation**.

## Evidence for separate pathways

Lesion and neuroimaging studies show that damage to area V4 selectively impairs colour perception, while damage to V5/MT selectively impairs the perception of motion. These attributes are therefore processed along **partially separate pathways** before being recombined into a unified percept.

| Module | Cortical area | Attribute |
| --- | --- | --- |
| Colour | V4 | Hue, surface colour |
| Motion | V5 / MT | Direction & speed |
| Form | V3 / IT | Shape, orientation |

## The problem this creates

Because each module operates semi-independently, the brain faces a downstream challenge: how are these separate feature signals reunited into the experience of a single object? This is the **binding problem**, and it is the central puzzle that the next file addresses.`,
  },
  {
    id: "f_binding", name: "Binding & Attention", week: 6,
    md: `# CLO 16: Feature binding and temporal synchrony

The binding problem has several proposed solutions, none of which is universally accepted. The most influential is the *temporal synchrony hypothesis*.

## Synchrony as a binding tag

On this account, neurons representing features of the same object fire in synchrony — in temporal lockstep — and this shared timing acts as a tag that binds the features together. Attention is also implicated: when attention is unavailable or overloaded, features from different objects can be erroneously combined, producing what are called *illusory conjunctions*.

## Feature Integration Theory

Treisman's Feature Integration Theory formalises this idea: focused spatial attention acts as the "glue" that binds features detected at a single location into one object representation. In its absence binding fails and conjunction errors rise sharply.

# CLO 18: Object files and the persistence of identity

Once features are bound, the visual system maintains a temporary representation called an **object file**. An object file tracks a particular object over time and space, updating its properties without re-identifying it from scratch.

> In object-reviewing experiments, a property previewed on a moving object is recognised faster when it reappears on the *same* object — even after it has changed location.`,
  },
];

// ---- Citation registry (quotes = exact sentence text to highlight) ----
const CITES = {
  "W4C17": { id: "W4C17", label: "W4·C17", kind: "note", noteId: "clo17",
    quotes: ["These attributes are therefore processed along partially separate pathways before being recombined into a unified percept."],
    preview: "These attributes are therefore processed along partially separate pathways before being recombined into a unified percept." },
  "W4C17b": { id: "W4C17b", label: "W4·C17", kind: "note", noteId: "clo17",
    quotes: [
      "Instead, distinct attributes — colour, motion, orientation, and depth — are extracted by anatomically and functionally specialised modules.",
      "This organising principle is known as functional modularisation.",
    ],
    preview: "Distinct attributes — colour, motion, orientation, depth — are extracted by specialised modules; this is functional modularisation." },
  "W6C16": { id: "W6C16", label: "W6·C16", kind: "note", noteId: "clo16",
    quotes: ["On this account, neurons representing features of the same object fire in synchrony — in temporal lockstep — and this shared timing acts as a tag that binds the features together."],
    preview: "Neurons representing features of the same object fire in synchrony, and this shared timing acts as a tag that binds the features together." },
  "W6C16b": { id: "W6C16b", label: "W6·C16", kind: "note", noteId: "clo16",
    quotes: ["Attention is also implicated: when attention is unavailable or overloaded, features from different objects can be erroneously combined, producing what are called illusory conjunctions."],
    preview: "When attention is unavailable or overloaded, features from different objects can be combined, producing illusory conjunctions." },
  "W6C16c": { id: "W6C16c", label: "W6·C16", kind: "note", noteId: "clo16",
    quotes: ["Treisman's Feature Integration Theory formalises this idea: focused spatial attention acts as the \"glue\" that binds features detected at a single location into one object representation."],
    preview: "Treisman's Feature Integration Theory: focused spatial attention is the 'glue' that binds features at a single location." },
  "INF1": { id: "INF1", label: "in", kind: "inference",
    preview: "Inference — not stated verbatim in your notes. Combines the synchrony tag (W6·C16) with the attention account to conclude attention is necessary for correct binding." },
  "INF2": { id: "INF2", label: "in", kind: "inference",
    preview: "Inference — derived from FIT (W6·C16): if attention supplies the binding 'glue', dividing it should increase conjunction errors." },
  "GK1": { id: "GK1", label: "gk", kind: "gk",
    preview: "General knowledge — widely accepted in vision science but outside your imported notes: there is no single anatomical 'binding centre'." },
  "GK2": { id: "GK2", label: "gk", kind: "gk",
    preview: "General knowledge — background context not contained in your notes." },
};

// ---- Pre-seeded conversation ----
const SEED_THREAD = [
  { role: "user", text: "Can you explain the binding problem in visual perception?" },
  { role: "tutor", confidence: "high", mode: "full",
    reason: "Every factual claim maps to a sentence in your notes. The only ungrounded statement is a closing piece of general knowledge, which is flagged as such.",
    answer: [
      { t: "The binding problem asks how the brain re-combines separately-processed visual features — such as colour, motion, and orientation — into the perception of a single coherent object.", chips: ["W4C17b"] },
      { t: "This problem arises because those attributes are processed along partially separate cortical pathways before any unified percept exists.", chips: ["W4C17"] },
      { t: "The most influential proposed solution is temporal synchrony: neurons coding features of the same object fire in lockstep, and that shared timing tags them as belonging together.", chips: ["W6C16"] },
      { t: "Attention appears to be necessary too — without it, features can be mis-combined into illusory conjunctions.", chips: ["W6C16b", "INF1"] },
      { t: "In short, there is no single 'binding centre' in the brain; unity is reconstructed dynamically rather than stored in one place.", chips: ["GK1"] },
    ],
    sources: 2,
  },
];

const FOLLOWUP = {
  question: "How does attention prevent illusory conjunctions?",
  answer: [
    { t: "Illusory conjunctions occur when features that belong to different objects are bound together incorrectly — for example, reporting a red X after briefly seeing a red O beside a green X.", chips: ["W6C16b"] },
    { t: "Treisman's Feature Integration Theory proposes that focused spatial attention supplies the 'glue' that correctly binds features detected at the same location.", chips: ["W6C16c"] },
    { t: "It follows that when attention is divided or exposure is too brief, this binding mechanism fails and conjunction errors rise sharply.", chips: ["W6C16b", "INF2"] },
    { t: "So attention is not merely selective — on this view it is partly constitutive of accurate perception.", chips: ["GK2"] },
  ],
  confidence: "medium",
  reason: "One claim draws on outside reasoning — an inference that goes beyond what your notes state — and the closing line is general knowledge. The core mechanism is still fully cited.",
  sources: 1,
  retrieved: ["W6·C16 — Feature binding & synchrony", "W4·C17 — Functional modularisation"],
};

// the SAME question answered in NOTES-ONLY mode — a genuinely different,
// notes-bounded response (no inference / general knowledge), with an
// explicit note about where the notes stop.
const FOLLOWUP_NOTES = {
  question: "How does attention prevent illusory conjunctions?",
  answer: [
    { t: "Illusory conjunctions are cases where features belonging to different objects are bound together incorrectly.", chips: ["W6C16b"] },
    { t: "Your notes attribute correct binding to Treisman's Feature Integration Theory, in which focused spatial attention is the 'glue' that binds features detected at a single location.", chips: ["W6C16c"] },
    { t: "They add that when attention is unavailable or overloaded, features from different objects get combined into exactly these illusory conjunctions — so it is sustained, focused attention that keeps binding accurate.", chips: ["W6C16b"] },
  ],
  confidence: "high",
  reason: "Notes-only mode: every claim here is taken directly from sentences in your notes. No inference or general knowledge was added.",
  boundary: "Your notes don't go further on attention's broader role in perception, so I've stopped there rather than reason beyond them.",
  sources: 1,
  retrieved: ["W6·C16 — Feature binding & synchrony"],
};

Object.assign(window, { SEED_FILES, CITES, SEED_THREAD, FOLLOWUP, FOLLOWUP_NOTES });
