import type { CoreServices } from "../coreServices";
import type { CoreEventSink } from "../events";
import type { CoreHandlers } from "./catalogDispatch";

/** What connects a decision model in Settings: a custom API, or the person's own key for a native one. */
export function decisionConnectionHandlers(
  services: Pick<CoreServices, "customDecisions" | "decisions">,
  emit: CoreEventSink,
): Pick<
  CoreHandlers,
  "inf:decisions:custom" | "inf:decisions:key:set" | "inf:decisions:key:remove"
> {
  return {
    "inf:decisions:custom": async (action) => {
      const removed = await services.customDecisions.act(action);
      for (const provider of removed) services.decisions.removeProvider(provider);
      emit("inf:models:changed", { ok: true });
      return services.decisions.view();
    },
    "inf:decisions:key:set": (id, key) => services.decisions.setKey(id, key),
    "inf:decisions:key:remove": (id) => services.decisions.removeKey(id),
  };
}
