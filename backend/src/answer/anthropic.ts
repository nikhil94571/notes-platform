/* ============================================================
   ANTHROPIC PROVIDER — real Claude Citations API.
   Sends one document block per retrieved section (order =
   document_index) plus the question, then maps the verbatim
   char_location citations back onto our domain types.
   NOTE: Citations are INCOMPATIBLE with Structured Outputs —
   we parse the content blocks by hand instead.
   ============================================================ */

import Anthropic from "@anthropic-ai/sdk";

import { estimateCost } from "../config.js";
import type {
  AnswerProvider,
  AnswerRequest,
  AnswerResult,
  AnswerSentence,
  Citation,
  Confidence,
  RetrievedSection,
} from "../types.js";
import { buildSystemPrompt } from "./prompts.js";
import { sectionLabel } from "./mock.js";

export class AnthropicProvider implements AnswerProvider {
  readonly name = "anthropic";
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(cfg: { apiKey: string; model: string }) {
    this.client = new Anthropic({ apiKey: cfg.apiKey });
    this.model = cfg.model;
  }

  async answer(req: AnswerRequest): Promise<AnswerResult> {
    const { retrieved, question, mode } = req;

    // Conversation history → prior plain-text turns (oldest→newest). Documents
    // are attached ONLY to the current user turn, so char_location document_index
    // still maps cleanly onto `retrieved`. Cap turns + answer length to bound
    // input tokens.
    const priorTurns = (req.history ?? []).slice(-4).flatMap((t) => [
      { role: "user" as const, content: t.question },
      { role: "assistant" as const, content: t.answer.slice(0, 1200) },
    ]);

    // Document blocks: position in this array IS the document_index the API
    // reports back in char_location citations.
    const documents = retrieved.map((r) => ({
      type: "document" as const,
      source: {
        type: "text" as const,
        media_type: "text/plain" as const,
        data: r.section.md,
      },
      title: sectionLabel(r),
      citations: { enabled: true },
    }));

    const response = await this.client.messages.create({
      model: this.model,
      // Generous cap so multi-part / whole-exam questions don't truncate. You
      // only pay for tokens generated, so a high ceiling is free for short
      // answers; 8000 is well under the non-streaming timeout threshold.
      max_tokens: 8000,
      // Adaptive thinking is the on-mode for Opus 4.x; the installed SDK's
      // ThinkingConfigParam union predates "adaptive", so cast just this field.
      thinking: { type: "adaptive" } as unknown as Anthropic.ThinkingConfigParam,
      system: buildSystemPrompt(mode),
      messages: [
        ...priorTurns,
        {
          role: "user",
          content: [...documents, { type: "text", text: question }],
        },
      ],
    });

    return this.parse(response, retrieved, mode);
  }

  /** Map the response content blocks → AnswerResult. */
  private parse(
    response: Anthropic.Message,
    retrieved: RetrievedSection[],
    mode: AnswerRequest["mode"],
  ): AnswerResult {
    const sentences: AnswerSentence[] = [];
    const citedSectionIds = new Set<string>();

    for (const block of response.content) {
      // Narrow the content-block union to text blocks; only those carry
      // claim text + citations. The SDK's TextBlock type includes `citations`.
      if (block.type !== "text") continue;
      const text = block.text;
      if (text.trim().length === 0) continue; // skip the trailing empty block

      const citations: Citation[] = [];
      for (const c of block.citations ?? []) {
        if (c.type !== "char_location") continue;
        const r = retrieved[c.document_index];
        if (!r) continue; // defensive: unknown index → drop
        const label = sectionLabel(r);
        citations.push({
          sectionId: r.section.id,
          fileId: r.section.fileId,
          label,
          citedText: c.cited_text,
          startChar: c.start_char_index,
          endChar: c.end_char_index,
        });
        citedSectionIds.add(r.section.id);
      }

      // A block with no citations is ungrounded connective/inference prose.
      const sentence: AnswerSentence =
        citations.length > 0
          ? { text, citations }
          : { text, citations: [], ungrounded: "inference" };
      sentences.push(sentence);
    }

    const { confidence, reason } = this.classify(sentences);
    const boundary = this.detectBoundary(sentences, mode);

    return {
      mode,
      sentences,
      confidence,
      reason,
      ...(boundary ? { boundary } : {}),
      sources: citedSectionIds.size,
      retrieved: retrieved.map((r) => ({
        label: sectionLabel(r),
        title: r.section.title,
      })),
      usage: this.usage(response.usage),
    };
  }

  /** high = all sentences cited; medium = some uncited; low = most uncited. */
  private classify(sentences: AnswerSentence[]): {
    confidence: Confidence;
    reason: string;
  } {
    const total = sentences.length;
    if (total === 0) {
      return { confidence: "low", reason: "The model produced no answer." };
    }
    const cited = sentences.filter((s) => s.citations.length > 0).length;
    if (cited === total) {
      return {
        confidence: "high",
        reason: "Every sentence is grounded in a cited note passage.",
      };
    }
    if (cited * 2 >= total) {
      return {
        confidence: "medium",
        reason: `${cited} of ${total} sentences are grounded in cited notes.`,
      };
    }
    return {
      confidence: "low",
      reason: `Only ${cited} of ${total} sentences are grounded in cited notes.`,
    };
  }

  /** In notesOnly mode, a trailing uncited hedging sentence signals the notes
   *  fell short — surface it as a boundary note. Otherwise undefined. */
  private detectBoundary(
    sentences: AnswerSentence[],
    mode: AnswerRequest["mode"],
  ): string | undefined {
    if (mode !== "notesOnly" || sentences.length === 0) return undefined;
    const last = sentences[sentences.length - 1]!;
    if (last.citations.length > 0) return undefined;
    const t = last.text.toLowerCase();
    const hedges = ["do not cover", "don't cover", "not covered", "no information", "notes do not", "outside the"];
    if (hedges.some((h) => t.includes(h))) return last.text;
    return undefined;
  }

  private usage(u: Anthropic.Usage): AnswerResult["usage"] {
    const inputTokens = u.input_tokens;
    const outputTokens = u.output_tokens;
    const cacheRead = u.cache_read_input_tokens ?? 0;
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    return {
      inputTokens,
      outputTokens,
      cacheReadInputTokens: cacheRead,
      cacheCreationInputTokens: cacheWrite,
      estimatedCostUsd: estimateCost(
        this.model,
        inputTokens,
        outputTokens,
        cacheRead,
        cacheWrite,
      ),
      model: this.model,
    };
  }
}
