import type { AnyModel, Model, Provider } from "@earendil-works/pi-ai";
import { OPENCODE_GO_PROVIDER_ID } from "@shared/providers";

/**
 * Muse Ember 1.1 Free as OpenCode's own model list (`/inference/go/v1/models`)
 * names it, priced at list price (free). Pi 1.8.0 bundles no Muse Ember row
 * for opencode-go, so until Pi lists it the row lands only when pi.dev's
 * overlay refresh lands - up to Pi's 4-hour window after OpenCode adds it.
 * The row is copied from the catalog definition Pi itself serves for it, so
 * a run can use it from the bundled catalog alone (issue #955).
 */
// i18n-exempt: model name
export const OPENCODE_GO_EMBER_MODEL: Model<"openai-responses"> = {
  id: "muse-ember-1.1-free",
  name: "Muse Ember 1.1 Free",
  api: "openai-responses",
  provider: OPENCODE_GO_PROVIDER_ID,
  baseUrl: "https://opencode.ai/inference/go/openai/v1",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_048_576,
  maxTokens: 270_000,
  compat: { sessionAffinityFormat: "openai-nosession" },
  thinkingLevelMap: {
    off: null,
    minimal: "minimal",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
  },
  inputLimits: {
    images: {
      resize: {
        maxWidth: 2000,
        maxHeight: 2000,
        maxBytes: 4_718_592,
        jpegQuality: 80,
      },
    },
  },
  type: "chat",
} satisfies Model<"openai-responses">;

const listsEmber = (models: readonly AnyModel[]): boolean =>
  models.some(
    (model) => model.id === OPENCODE_GO_EMBER_MODEL.id && (model.type ?? "chat") === "chat",
  );

/**
 * Pi's opencode-go provider with Muse Ember 1.1 Free added when Pi's own
 * list has no chat row of that id. A model Pi lists - bundled or from the
 * pi.dev overlay - replaces ours of the same id, so the wrap retires itself
 * model by model. Delete this wrap with the Pi update that bundles the row
 * (the same terms as `openCodeGoDecisions.ts`).
 */
export function withOpenCodeGoEmber(stock: Provider): Provider {
  return {
    ...stock,
    getModels: () => {
      const listed = stock.getModels();
      return listsEmber(listed) ? listed : [...listed, OPENCODE_GO_EMBER_MODEL];
    },
    getAllModels: () => {
      const listed = stock.getAllModels?.() ?? stock.getModels();
      return listsEmber(listed) ? listed : [...listed, OPENCODE_GO_EMBER_MODEL];
    },
  };
}
