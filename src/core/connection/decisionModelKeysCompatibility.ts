import type { SecretsView } from "@shared/secrets";
import { contractChange, listsChange } from "./contractChanges";

/**
 * A native decision model's key kept in Secrets (`decision-model-keys.md`).
 * A view from before the change reads a Secrets entry's `consumer` as a
 * closed set, so one such key would leave its whole Secrets page unreadable.
 */
export const DECISION_MODEL_KEYS = contractChange("decision-model-keys");

/** The `consumer` of the decision models' keys, which older views cannot read. */
const KEYS_CONSUMER = "decision-models";

const SECRETS_VIEWS = new Set(["inf:secrets:view", "inf:secrets:entry", "inf:secrets:action"]);

/**
 * An answer as a view without the change reads it: a decision model's key in
 * Secrets without its `consumer`, which that view shows as a key kept for a
 * sign-in.
 */
export function decisionModelKeysFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (listsChange(changes, DECISION_MODEL_KEYS) || !SECRETS_VIEWS.has(channel)) return value;
  if (!value || typeof value !== "object") return value;
  const view = value as SecretsView;
  if (!Array.isArray(view.entries)) return value;
  return {
    ...view,
    entries: view.entries.map((entry) => {
      if (entry.consumer !== KEYS_CONSUMER) return entry;
      const { consumer: _consumer, unnamed: _unnamed, ...rest } = entry;
      return rest;
    }),
  };
}
