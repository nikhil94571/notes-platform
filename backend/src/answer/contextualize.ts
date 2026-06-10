/* ============================================================
   QUERY CONTEXTUALIZATION — resolve a follow-up into a standalone
   search query using the recent conversation.

   A follow-up like "explain that more" or "why does it happen?"
   has no standalone meaning, so retrieving on its raw text fails.
   When there is conversation history, a cheap Haiku call rewrites
   the message into a self-contained query (resolving "that/it/this")
   that the normal retrieval pipeline can use. The ANSWER call still
   sees the original message + full history; only RETRIEVAL uses the
   rewrite.

   Mirrors retrieve/plan.ts: a forced tool call, thinking disabled,
   and FAIL OPEN — any API/parse error returns the original question
   and warns to stderr; it NEVER throws.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import type { ChatTurn } from "../types.js";

/** Rewrites a (possibly referring) follow-up into a standalone search query. */
export interface Contextualizer {
  readonly name: string;
  /** Returns a self-contained query for retrieval. With no history, returns the
   *  question unchanged. Never throws. */
  contextualize(question: string, history: ChatTurn[]): Promise<string>;
}

const SYSTEM_PROMPT =
  "You rewrite a student's latest message into a STANDALONE search query for " +
  "retrieving their course notes. Use the recent conversation to resolve any " +
  "references — pronouns ('that', 'it', 'this', 'these'), and elliptical " +
  "follow-ups ('explain more', 'why?', 'what about the other one') — into an " +
  "explicit query naming the actual topic. If the message is already " +
  "self-contained, return it unchanged. Return ONE concise query (a phrase or " +
  "question), not the full answer.";

const QUERY_TOOL: Anthropic.Tool = {
  name: "submit_query",
  description:
    "Submit the standalone search query for retrieving the student's notes.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "A self-contained query with all references resolved from the conversation.",
      },
    },
    required: ["query"],
  },
};

/** Trim history to the most recent turns and keep each answer short, so the
 *  rewrite prompt stays cheap. Oldest→newest order preserved. */
function recentHistory(history: ChatTurn[], maxTurns = 4): ChatTurn[] {
  return history
    .slice(-maxTurns)
    .map((t) => ({ question: t.question, answer: t.answer.slice(0, 600) }));
}

function renderHistory(history: ChatTurn[]): string {
  return recentHistory(history)
    .map((t) => `Student: ${t.question}\nTutor: ${t.answer}`)
    .join("\n\n");
}

export class LLMContextualizer implements Contextualizer {
  readonly name = "llm";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model?: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model || "claude-haiku-4-5";
  }

  async contextualize(question: string, history: ChatTurn[]): Promise<string> {
    if (!history || history.length === 0) return question;
    try {
      const response = await this.call(question, history);
      const query = this.parse(response);
      const trimmed = typeof query === "string" ? query.trim() : "";
      return trimmed.length > 0 ? trimmed : question;
    } catch (err) {
      console.warn(
        `LLMContextualizer: failing open (${err instanceof Error ? err.message : String(err)}); using the raw question for retrieval.`,
      );
      return question;
    }
  }

  /** Make the Claude call. A protected seam so tests can stub the network. */
  protected async call(
    question: string,
    history: ChatTurn[],
  ): Promise<Anthropic.Message> {
    return this.client.messages.create({
      model: this.model,
      max_tokens: 300,
      thinking: { type: "disabled" },
      system: SYSTEM_PROMPT,
      tools: [QUERY_TOOL],
      tool_choice: { type: "tool", name: "submit_query" },
      messages: [
        {
          role: "user",
          content: `Conversation so far:\n${renderHistory(history)}\n\nLatest message: ${question}`,
        },
      ],
    });
  }

  private parse(response: Anthropic.Message): unknown {
    for (const block of response.content) {
      if (block.type !== "tool_use" || block.name !== "submit_query") continue;
      const input = block.input as { query?: unknown };
      return input.query;
    }
    return null;
  }
}

/** Deterministic, network-free contextualizer for offline/tests. Resolves only
 *  the trivial case: a short referring follow-up borrows the previous question's
 *  topic; otherwise returns the question unchanged. */
export class MockContextualizer implements Contextualizer {
  readonly name = "mock";
  async contextualize(question: string, history: ChatTurn[]): Promise<string> {
    if (!history || history.length === 0) return question;
    const refers = /\b(that|it|this|these|those|more|why|how come|the other)\b/i.test(
      question,
    );
    const last = history[history.length - 1];
    if (refers && last) return `${last.question} — ${question}`;
    return question;
  }
}

export function createContextualizer(cfg: {
  provider: "anthropic" | "mock";
  apiKey?: string;
  model?: string;
}): Contextualizer {
  if (cfg.provider === "anthropic" && cfg.apiKey) {
    return new LLMContextualizer({ apiKey: cfg.apiKey, model: cfg.model });
  }
  return new MockContextualizer();
}
