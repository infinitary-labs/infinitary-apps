import type { CoreServices } from "../coreServices";
import type { CoreEventSink } from "../events";
import type { CoreHandlers } from "./catalogDispatch";

export function customDecisionHandler(
  services: Pick<CoreServices, "customDecisions" | "decisions">,
  emit: CoreEventSink,
): CoreHandlers["inf:decisions:custom"] {
  return async (action) => {
    const removed = await services.customDecisions.act(action);
    for (const provider of removed) services.decisions.removeProvider(provider);
    emit("inf:models:changed", { ok: true });
    return services.decisions.view();
  };
}
