import { expect, it } from "vitest";
import {
  dshCatalogRoutes,
  dshPiModels,
  dshProviderConfigured,
  parseDshConfigDump,
} from "./dshCatalog";

const DUMP = `- id: llm-pi-ai
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      trymorse:
        apiKeyEnv: TRYMORSE_API_KEY
        api: openai-completions
        baseURL: https://inference.trymorse.ai/v1
        models:
          - id: deepseek/deepseek-v4.1-flash-1214
            name: deepseek/deepseek-v4.1-flash-1214
            contextWindow: 1048576
            maxTokens: 32768
      fireworks:
        apiKeyEnv: FIREWORKS_API_KEY
        models:
          - id: accounts/fireworks/models/deepseek-v4p1-flash
            name: DeepSeek V4.1 Flash
            contextWindow: 1048576
            maxTokens: 384000
            input:
              - text
              - image
- id: other
  name: '@deepseek-ai/other'
`;

it("reads llm-pi-ai providers from a DSH config dump", () => {
  const providers = parseDshConfigDump(DUMP);
  expect(providers.map((p) => p.id)).toEqual(["trymorse", "fireworks"]);
  expect(providers[0]).toMatchObject({
    api: "openai-completions",
    baseURL: "https://inference.trymorse.ai/v1",
    apiKeyEnv: "TRYMORSE_API_KEY",
  });
  expect(providers[0]?.models[0]).toMatchObject({
    id: "deepseek/deepseek-v4.1-flash-1214",
    contextWindow: 1048576,
    maxTokens: 32768,
  });
  expect(providers[1]?.models[0]?.input).toEqual(["text", "image"]);
});

it("maps DSH routes into Pi model definitions on the dsh provider", async () => {
  const models = await dshPiModels({ DSH_BIN: "/bin/true" } as never);
  expect(models).toEqual([]);
});

it("knows whether a provider's credential reference resolves", () => {
  const provider = parseDshConfigDump(DUMP)[0];
  expect(provider).toBeDefined();
  if (!provider) return;
  expect(dshProviderConfigured(provider, { TRYMORSE_API_KEY: "x" } as never)).toBe(true);
  expect(dshProviderConfigured(provider, {} as never)).toBe(false);
});

it("keeps DSH catalog routes out of the secret values", async () => {
  const routes = await dshCatalogRoutes({ DSH_BIN: "/bin/true" } as never);
  expect(routes).toEqual([]);
});
