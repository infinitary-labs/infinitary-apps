import type { ModelCapability } from "../routing/capability";
import type { ModelRuntime } from "./types";

/**
 * Reads a routed model's def out of the Pi runtimes, so routing can check a
 * candidate BEFORE it is chosen (routing redesign stage 1). It lives here
 * because the def is a Pi type and every `@earendil-works/*` touchpoint
 * stays behind src/main/pi/ (lint-enforced).
 *
 * The defs come from the same `getModel` every session resolves through,
 * which `createModelRuntime` has already wrapped in `withHonestReasoning` -
 * so what routing reads is the CORRECTED def, not the catalog's claim. That
 * ordering is the point: a model whose def claims a reasoning parameter it
 * rejects reads as non-reasoning here, and the high-tier check sees it.
 *
 * Runtimes are consulted in order and the first one holding the model wins.
 * A model no runtime knows returns undefined - Claude models served by
 * their own client, and custom models.json entries, are unknown
 * rather than incapable.
 */
export function createModelCapabilityLookup(
  runtimes: () => ModelRuntime[],
): (ref: { provider: string; id: string }) => ModelCapability | undefined {
  return (ref) => {
    for (const runtime of runtimes()) {
      let def: ReturnType<ModelRuntime["getModel"]>;
      try {
        def = runtime.getModel(ref.provider, ref.id);
      } catch {
        continue;
      }
      if (!def) continue;
      return {
        reasoning: def.reasoning,
        input: def.input,
        contextWindow: def.contextWindow,
      };
    }
    return undefined;
  };
}

/**
 * A model's context window, from the same Pi runtimes' model defs (the
 * app's own model configs). The exact provider and model wins; a model
 * another runtime knows under a provider alias (Claude's client provider
 * against the catalog's `anthropic` provider) falls back to its model id.
 */
export function createContextWindowLookup(
  runtimes: () => ModelRuntime[],
): (ref: { provider: string; id: string }) => number | null {
  return (ref) => {
    const models = listedModels(runtimes());
    const exact = models.find((model) => model.provider === ref.provider && model.id === ref.id);
    if (exact) return exact.contextWindow;
    const fallback = models.find((model) => model.id === ref.id);
    return fallback ? fallback.contextWindow : null;
  };
}

type ListedModel = { provider: string; id: string; contextWindow: number };

function listedModels(runtimes: ModelRuntime[]): ListedModel[] {
  const models: ListedModel[] = [];
  for (const runtime of runtimes) {
    let listed: ReturnType<ModelRuntime["getModels"]>;
    try {
      listed = runtime.getModels();
    } catch {
      continue;
    }
    for (const model of listed) {
      if (
        typeof model.provider !== "string" ||
        typeof model.id !== "string" ||
        typeof model.contextWindow !== "number" ||
        model.contextWindow <= 0
      ) {
        continue;
      }
      models.push({ provider: model.provider, id: model.id, contextWindow: model.contextWindow });
    }
  }
  return models;
}
