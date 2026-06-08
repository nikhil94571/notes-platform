/* ============================================================
   ENGINE — picks the answer provider behind one interface.
   ============================================================ */

import type { AnswerProvider } from "../types.js";
import { AnthropicProvider } from "./anthropic.js";
import { MockProvider } from "./mock.js";

/** Build the configured answer provider. Throws if the real provider is
 *  requested without an API key. */
export function createAnswerProvider(cfg: {
  provider: "anthropic" | "mock";
  apiKey?: string;
  model: string;
}): AnswerProvider {
  if (cfg.provider === "anthropic") {
    if (!cfg.apiKey) {
      throw new Error(
        "AnthropicProvider requires an API key (set ANTHROPIC_API_KEY or use the mock provider).",
      );
    }
    return new AnthropicProvider({ apiKey: cfg.apiKey, model: cfg.model });
  }
  return new MockProvider();
}
