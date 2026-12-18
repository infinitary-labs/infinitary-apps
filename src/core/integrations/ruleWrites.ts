import { randomUUID } from "node:crypto";
import { actionSignature } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationSettingsStore } from "./store";

/**
 * Set the rule of some of one connection's actions, each to allowed or asking,
 * writing the approvals and the rule marks once however many actions change:
 * signing a connection in again ends Always allow on every action of a server
 * that may list hundreds, and writing both files per action held the app's
 * main thread. `all` is the approvals a caller already read in this turn.
 */
export function writeRules(
  store: IntegrationSettingsStore,
  ref: string,
  moves: readonly { spec: IntegrationActionSpec; allowed: boolean }[],
  all = store.approvals(),
): void {
  if (moves.length === 0) return;
  const actions = all[ref] ?? {};
  for (const { spec, allowed } of moves)
    if (allowed) actions[spec.name] = actionSignature(spec);
    else delete actions[spec.name];
  if (Object.keys(actions).length) all[ref] = actions;
  else delete all[ref];
  store.writeApprovals(all);
  // Any change of the rule or the switch ends Allow for the rest of this task (INF-2993).
  const marks = store.ruleMarks();
  marks[ref] = { ...(marks[ref] ?? {}) };
  for (const { spec } of moves) marks[ref][spec.name] = randomUUID();
  store.writeRuleMarks(marks);
}
