import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Model, Provider } from "@earendil-works/pi-ai";
import { OPENCODE_GO_PROVIDER_ID } from "@shared/providers";
import { afterAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { catalogRefreshesSettled, createModelRuntime } from "./modelRuntime";
import { OPENCODE_GO_EMBER_MODEL, withOpenCodeGoEmber } from "./openCodeGoEmber";

// Intent: Pi 1.8.0 bundles no Muse Ember row for opencode-go (issue #955), so
// the shipped catalog cannot list Muse Ember 1.1 Free until Pi's pi.dev
// overlay refresh lands. The wrap adds the one row until Pi lists it, and a
// row Pi lists replaces ours by id.

const spark = {
  id: "muse-spark-1.3-contributor",
  name: "Muse Spark 1.3 Contributor",
  api: "openai-responses",
  provider: OPENCODE_GO_PROVIDER_ID,
  baseUrl: "https://opencode.ai/inference/go/openai/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0.1, output: 0.2, cacheRead: 0.002, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 131_072,
  type: "chat",
} satisfies Model<"openai-responses">;

describe("withOpenCodeGoEmber", () => {
  it("adds Muse Ember 1.1 Free to a provider that does not list it", () => {
    const stock = {
      id: OPENCODE_GO_PROVIDER_ID,
      getModels: () => [spark],
      getAllModels: () => [spark],
    } as unknown as Provider;
    const wrapped = withOpenCodeGoEmber(stock);
    expect(wrapped.getModels().map((model) => model.id)).toEqual([
      "muse-spark-1.3-contributor",
      "muse-ember-1.1-free",
    ]);
    expect(wrapped.getAllModels?.().map((model) => model.id)).toEqual([
      "muse-spark-1.3-contributor",
      "muse-ember-1.1-free",
    ]);
    expect(wrapped.getModels().find((model) => model.id === "muse-ember-1.1-free")).toEqual(
      OPENCODE_GO_EMBER_MODEL,
    );
  });

  it("keeps Pi's own row when Pi lists Muse Ember 1.1 Free", () => {
    const catalogEmber = { ...OPENCODE_GO_EMBER_MODEL, name: "Muse Ember 1.1 Free (catalog)" };
    const stock = {
      id: OPENCODE_GO_PROVIDER_ID,
      getModels: () => [spark, catalogEmber],
      getAllModels: () => [spark, catalogEmber],
    } as unknown as Provider;
    const wrapped = withOpenCodeGoEmber(stock);
    expect(wrapped.getModels().map((model) => model.name)).toEqual([
      "Muse Spark 1.3 Contributor",
      "Muse Ember 1.1 Free (catalog)",
    ]);
    expect(
      wrapped.getAllModels?.().filter((model) => model.id === "muse-ember-1.1-free"),
    ).toHaveLength(1);
  });
});

describe("the pinned catalog through the runtime factory (hermetic)", () => {
  let previousOffline: string | undefined;

  afterAll(async () => {
    await catalogRefreshesSettled();
    if (previousOffline === undefined) delete process.env.PI_OFFLINE;
    else process.env.PI_OFFLINE = previousOffline;
  });

  it("serves Muse Ember 1.1 Free for OpenCode Go with the network off", async () => {
    // Pi's own switch: the background overlay refresh stays off, so this
    // reads exactly what the pinned SDK bundles plus this app's wraps.
    previousOffline = process.env.PI_OFFLINE;
    process.env.PI_OFFLINE = "1";
    try {
      const dir = scratchDir("infinitary-opencode-go-ember-");
      writeFileSync(
        join(dir, "auth.json"),
        JSON.stringify({ [OPENCODE_GO_PROVIDER_ID]: { type: "api_key", key: "fake-go-key" } }),
        { mode: 0o600 },
      );
      const runtime = await createModelRuntime({
        authPath: join(dir, "auth.json"),
        modelsPath: join(dir, "models.json"),
      });
      expect(runtime.getModels(OPENCODE_GO_PROVIDER_ID).map((model) => model.id)).toContain(
        "muse-ember-1.1-free",
      );
      expect(runtime.getModel(OPENCODE_GO_PROVIDER_ID, "muse-ember-1.1-free")?.name).toBe(
        "Muse Ember 1.1 Free",
      );
    } finally {
      if (previousOffline === undefined) delete process.env.PI_OFFLINE;
      else process.env.PI_OFFLINE = previousOffline;
    }
  });
});
