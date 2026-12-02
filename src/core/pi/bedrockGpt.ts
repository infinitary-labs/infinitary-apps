import type { Model } from "@earendil-works/pi-ai";
import * as m from "@shared/i18n/messages.generated";
import { BEDROCK_PROVIDER_ID } from "@shared/providers";

export const bedrockGpt = {
  id: "global.openai.gpt-6.2-astra",
  get name() {
    return m.bedrockGptAstraGlobal();
  },
  api: "bedrock-converse-stream",
  provider: BEDROCK_PROVIDER_ID,
  baseUrl: "https://bedrock-runtime.us-east-1.amazonaws.com",
  reasoning: true,
  input: ["text", "image"],
  cost: {
    input: 8,
    output: 40,
    cacheRead: 0.4,
    cacheWrite: 10,
    tiers: [{ inputTokensAbove: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }],
  },
  contextWindow: 1050000,
  maxTokens: 128000,
  compat: { supportsStrictMode: true },
  thinkingLevelMap: { xhigh: "xhigh" },
  inputLimits: {
    images: {
      maxPerMessage: 20,
      resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 },
    },
  },
  type: "chat",
} satisfies Model<"bedrock-converse-stream">;
