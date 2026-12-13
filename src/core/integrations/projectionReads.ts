import { integrationRenameWords } from "@shared/integrations";
import { type IntegrationActionSpec, requiredInputs } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { eventShown } from "./eventViews";
import { HELD_ROSTER_WORDS } from "./heldWords";
import { placeAsksWords } from "./placeAsks";
import type { IntegrationPlaceKeep, IntegrationSettingsStore } from "./store";

/**
 * One synchronous read-only projection's validated store snapshots: created
 * after `rows()` reconciliation and never stored on the service, so it cannot
 * outlive a synchronous projection or cross an `await` or write.
 */
export type ProjectionReads = {
  approvals: () => Record<string, Record<string, string>>;
  chosenAsks: () => Record<string, string[]> | undefined;
  placeKeeps: () => Record<string, IntegrationPlaceKeep[]>;
};

export function createProjectionReads(store: IntegrationSettingsStore): ProjectionReads {
  let approvals: Record<string, Record<string, string>> | undefined;
  let chosenRead = false;
  let chosen: Record<string, string[]> | undefined;
  let placeKeeps: Record<string, IntegrationPlaceKeep[]> | undefined;
  return {
    approvals: () => (approvals ??= store.approvals()),
    chosenAsks: () => {
      if (!chosenRead) {
        chosenRead = true;
        chosen = store.chosenAsks();
      }
      return chosen;
    },
    placeKeeps: () => (placeKeeps ??= store.placeKeeps()),
  };
}

/** One action as a list names it: its rule, and the inputs it requires when it has any. */
function listedAction(spec: IntegrationActionSpec, rule: string): Record<string, unknown> {
  const required = requiredInputs(spec);
  return { name: spec.name, rule, ...(required.length > 0 ? { required } : {}) };
}

/** Format the first mate's roster line directly from row metadata without reading per-action rules. */
export function rosterLineOf(
  rows: readonly Row[],
  nameOf: (row: Row) => string,
): string | undefined {
  if (rows.length === 0) return undefined;
  return rows
    .map((row) => {
      const name = nameOf(row);
      const facts = [
        // i18n-exempt: roster line served to the first mate, which stays English
        row.connection.account ? `signed in as ${row.connection.account}` : undefined,
        row.settings.paused === true ? "paused" : undefined,
        row.connection.held ? HELD_ROSTER_WORDS[row.connection.held] : undefined,
        row.settings.renamed ? integrationRenameWords(row.settings.renamed) : undefined,
        // i18n-exempt: roster line served to the first mate, which stays English
        row.connection.health === "needs_reauth" ? "needs a sign-in again" : undefined,
      ].filter(Boolean);
      return facts.length > 0 ? `${name} (${facts.join(", ")})` : name;
    })
    .join("; ");
}

/** Format one roster entry directly from row metadata and a single action-rule pass. */
export function rosterEntryOf(
  row: Row,
  name: string,
  ruleOf: (spec: IntegrationActionSpec) => string,
): Record<string, unknown> {
  const asker = row.binding.asksItself?.name;
  return {
    name,
    id: row.connection.id,
    connection: row.ref,
    kind: row.binding.kind,
    ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
    ...(row.connection.account ? { account: row.connection.account } : {}),
    ...(asker ? { asks: placeAsksWords(asker) } : {}),
    health: row.connection.health,
    ...(row.settings.paused === true ? { paused: true } : {}),
    ...(row.connection.held
      ? { held: row.connection.held, heldWhy: HELD_ROSTER_WORDS[row.connection.held] }
      : {}),
    actions: row.connection.actions.map((spec) => listedAction(spec, ruleOf(spec))),
    ...(row.connection.events?.length
      ? { events: row.connection.events.map((event) => event.name) }
      : {}),
  };
}

/** Format one `show` answer directly from row metadata and a single action-rule pass. */
export function showRowOf(
  row: Row,
  name: string,
  ruleOf: (spec: IntegrationActionSpec) => string,
): Record<string, unknown> {
  const asker = row.binding.asksItself?.name;
  return {
    integration: name,
    id: row.connection.id,
    connection: row.ref,
    kind: row.binding.kind,
    ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
    ...(row.connection.account ? { account: row.connection.account } : {}),
    health: row.connection.health,
    ...(row.settings.paused === true ? { paused: true } : {}),
    ...(row.connection.held
      ? { held: row.connection.held, heldWhy: HELD_ROSTER_WORDS[row.connection.held] }
      : {}),
    ...(asker ? { asks: placeAsksWords(asker) } : {}),
    ...(row.connection.about ? { about: row.connection.about } : {}),
    actions: row.connection.actions.map((spec) => ({
      name: spec.name,
      effect: spec.effect,
      rule: ruleOf(spec),
      description: spec.offers ? `${spec.description} ${spec.offers}` : spec.description,
      input: spec.schema ?? spec.input.toJSONSchema(),
    })),
    ...(row.connection.events?.length
      ? {
          events: row.connection.events.map((spec) => eventShown(row.connection.id, spec)),
        }
      : {}),
  };
}
