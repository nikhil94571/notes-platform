import { describe, it, expect } from "vitest";

import {
  MockContextualizer,
  LLMContextualizer,
  createContextualizer,
} from "../src/answer/contextualize.js";
import type { ChatTurn } from "../src/types.js";

const HISTORY: ChatTurn[] = [
  { question: "What is long-term potentiation?", answer: "LTP is a lasting strengthening of synapses..." },
];

describe("MockContextualizer", () => {
  const c = new MockContextualizer();

  it("returns the question unchanged when there is no history", async () => {
    expect(await c.contextualize("What is LTP?", [])).toBe("What is LTP?");
  });

  it("resolves a referring follow-up using the previous question", async () => {
    const out = await c.contextualize("explain that more", HISTORY);
    expect(out).toContain("What is long-term potentiation?");
    expect(out).toContain("explain that more");
  });

  it("leaves a self-contained follow-up alone", async () => {
    const q = "What is the role of the hippocampus in memory?";
    expect(await c.contextualize(q, HISTORY)).toBe(q);
  });
});

describe("LLMContextualizer", () => {
  it("short-circuits with no history (no network call)", async () => {
    // No apiKey/network: with empty history it must not call the API.
    const c = new LLMContextualizer({ apiKey: "unused" });
    expect(await c.contextualize("anything", [])).toBe("anything");
  });

  it("fails open to the original question on API error", async () => {
    class Throwing extends LLMContextualizer {
      protected override async call(): Promise<never> {
        throw new Error("boom");
      }
    }
    const c = new Throwing({ apiKey: "unused" });
    expect(await c.contextualize("explain that more", HISTORY)).toBe("explain that more");
  });

  it("returns the model's rewritten query on success", async () => {
    class Stub extends LLMContextualizer {
      protected override async call(): Promise<any> {
        return { content: [{ type: "tool_use", name: "submit_query", input: { query: "long-term potentiation mechanism" } }] };
      }
    }
    const c = new Stub({ apiKey: "unused" });
    expect(await c.contextualize("explain that more", HISTORY)).toBe("long-term potentiation mechanism");
  });
});

describe("createContextualizer", () => {
  it("returns the mock when provider is mock", () => {
    expect(createContextualizer({ provider: "mock" }).name).toBe("mock");
  });
  it("returns the mock when anthropic but no key", () => {
    expect(createContextualizer({ provider: "anthropic" }).name).toBe("mock");
  });
  it("returns the llm when anthropic + key", () => {
    expect(createContextualizer({ provider: "anthropic", apiKey: "k" }).name).toBe("llm");
  });
});
