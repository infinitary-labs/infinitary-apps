import { type ModelChoice, modelChoiceOf } from "../acp/acpReading";

/** The model choice a session update carries, when it is a model update. */
export function updatedModelChoice(update: Record<string, unknown>): ModelChoice | undefined {
  if (update.sessionUpdate === "current_model_update") {
    return modelChoiceOf({
      models: { currentModelId: update.currentModelId, availableModels: [] },
    });
  }
  if (update.sessionUpdate === "config_option_update") {
    return modelChoiceOf({ configOptions: update.configOptions });
  }
  return undefined;
}

export function currentModelOf(update: Record<string, unknown>): string | undefined {
  return updatedModelChoice(update)?.current;
}
