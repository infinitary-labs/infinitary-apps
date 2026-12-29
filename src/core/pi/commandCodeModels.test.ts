import { describe, expect, it } from "vitest";
import { STARTER_SLOTS, TRACKED_FAMILIES } from "../../shared/modelSlots";
import {
  COMMAND_CODE_BASE_URL,
  COMMAND_CODE_MODELS,
  COMMAND_CODE_OPENAI_BASE_URL,
} from "./commandCodeModels";

const byId = new Map(COMMAND_CODE_MODELS.map((model) => [model.id, model]));

describe("the shipped Command Code model catalog", () => {
  it("routes Anthropic models to /provider and OpenAI models to /provider/v1", () => {
    expect(COMMAND_CODE_MODELS.length).toBe(119);
    expect(COMMAND_CODE_BASE_URL).toBe("https://api.commandcode.ai/provider");
    expect(COMMAND_CODE_OPENAI_BASE_URL).toBe("https://api.commandcode.ai/provider/v1");
    for (const model of COMMAND_CODE_MODELS) {
      expect(model.baseUrl, `${model.id} (${model.api})`).toBe(
        model.api === "anthropic-messages"
          ? "https://api.commandcode.ai/provider"
          : "https://api.commandcode.ai/provider/v1",
      );
    }
    expect(byId.get("deepseek/deepseek-v4.1-flash")?.api).toBe("anthropic-messages");
    expect(byId.get("z-ai/glm-5.3-flash")?.api).toBe("anthropic-messages");
    expect(byId.get("moonshotai/Kimi-K3")?.api).toBe("anthropic-messages");
    expect(byId.get("claude-haiku-5-5")?.api).toBe("anthropic-messages");
    expect(byId.get("xai/grok-4.7")?.api).toBe("openai-completions");
    expect(byId.get("gpt-6-luna")?.api).toBe("openai-responses");
  });

  it("places the four starters with their checked capabilities and prices", () => {
    expect(STARTER_SLOTS["command-code"]).toEqual({
      "moonshotai/Kimi-K3": ["high"],
      "xai/grok-4.7": ["medium"],
      "gpt-6-luna": ["low"],
      "claude-haiku-5-5": ["low"],
    });
    expect(byId.get("moonshotai/Kimi-K3")).toMatchObject({
      reasoning: true,
      input: ["text"],
      contextWindow: 1_000_000,
      cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 0 },
    });
    expect(byId.get("xai/grok-4.7")).toMatchObject({
      reasoning: true,
      input: ["text"],
      contextWindow: 500_000,
      cost: { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 },
    });
    expect(byId.get("gpt-6-luna")).toMatchObject({
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1_050_000,
      cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    });
    expect(byId.get("claude-haiku-5-5")).toMatchObject({
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1_000_000,
      cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    });
  });

  it("keeps the short tracked list with DeepSeek and GLM Flash standard, and fast variants by name", () => {
    const tracked = TRACKED_FAMILIES["command-code"];
    expect(tracked).toEqual({
      ids: [
        "deepseek/deepseek-v4.1-flash",
        "z-ai/glm-5.3-flash",
        "moonshotai/Kimi-K3",
        "xai/grok-4.7",
        "gpt-6-luna",
        "claude-haiku-5-5",
      ],
    });
    if (!tracked || tracked === "every") throw new Error("Command Code needs an explicit id list");
    for (const id of tracked.ids) expect(byId.has(id), id).toBe(true);
    expect(byId.get("deepseek/deepseek-v4.1-flash")).toMatchObject({
      reasoning: true,
      input: ["text"],
      contextWindow: 1_000_000,
      cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
    });
    expect(byId.get("z-ai/glm-5.3-flash")).toMatchObject({
      reasoning: true,
      input: ["text"],
      contextWindow: 1_048_576,
      cost: { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0 },
    });
    expect(byId.get("deepseek/deepseek-v4.1-flash-fast")).toBeDefined();
    expect(byId.get("z-ai/glm-5.3-flashx")).toBeDefined();
  });
});
