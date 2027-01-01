import { FACT_GAP } from "@shared/factGap";
import { changeRequestHostAt } from "@shared/forgeKinds";
import { FORGE_CLI_WORDS } from "@shared/forges";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_KIND_NAMES,
  INTEGRATION_RULE_WORDS,
  type IntegrationActionView,
  type IntegrationEffect,
  type IntegrationView,
} from "@shared/integrations";

/**
 * How an integration's row and its rules read, for the window's Settings
 * (`IntegrationRow`, `IntegrationGroups`) and the phones' (`phoneIntegrations.ts`).
 */

/** How a row's line says where it is: a code host's sign-in, or where a connection runs. */
export type IntegrationRowPlace = {
  /** A code host's sign-in, drawn in the first mate's computer's group. */
  codeHost?: boolean;
  /** The first mate's computer as a place ("on Mac mini"), where an MCP program runs. */
  where?: string;
};

/**
 * A row's mono line. A connection: "as octo@example.com · 22 actions", or
 * where an MCP server runs, "runs on Mac mini · 3 actions" for a program
 * and "mcp.linear.app · 3 actions" for an address, never the command,
 * which can hold a key's name or a path and stays in the open row. A code
 * host's sign-in in its computer's group, whose title already names who:
 * "clones and pushes · 2 actions". A paused one says so first, a server
 * names its kind, and a sign-in through GitHub CLI says so before the
 * count: "clones and pushes · through GitHub CLI · 2 actions".
 */
export function integrationRowSub(
  integration: IntegrationView,
  way?: "cli",
  place: IntegrationRowPlace = {},
): string {
  const on = integration.actions.filter((action) => action.enabled).length;
  const actions = m.settingsIntegrationsActionCount({ count: on });
  const who =
    integration.account && !place.codeHost
      ? m.settingsIntegrationsAs({ account: integration.account })
      : null;
  const runsAt = integration.runsAt;
  return [
    integration.paused ? m.settingsIntegrationsPaused() : null,
    integration.cloud
      ? m.integrationsCloudRunning({
          count: integration.cloud.tasks.filter((task) => task.running).length,
        })
      : null,
    // A server's row names its kind; a kind's public host listed among its servers (gitlab.com) needs none.
    integration.host && !changeRequestHostAt(integration.host)?.publicHostIsServerRow
      ? INTEGRATION_KIND_NAMES[integration.kind]
      : null,
    who,
    place.codeHost ? m.settingsForgeDeviceRole() : null,
    way === "cli" ? FORGE_CLI_WORDS.through : null,
    runsAt?.kind === "program" && place.where
      ? m.settingsIntegrationsRunsAt({ where: place.where })
      : runsAt?.kind === "address"
        ? runsAt.host
        : null,
    actions,
  ]
    .filter(Boolean)
    .join(FACT_GAP);
}

/**
 * An action's rule as Settings draws it: where the connection's place asks
 * itself (`IntegrationView.asker`, docs/integrations.md "The rules"), Always
 * allowed reads as that place asking, such as Google asks.
 */
export function ruleWords(rule: IntegrationActionView["rule"], asker?: string): string {
  return asker && rule === "allow"
    ? m.settingsIntegrationsRuleAsker({ asker })
    : INTEGRATION_RULE_WORDS[rule];
}

/** An open connection's groups, in the order they draw. */
export const INTEGRATION_EFFECTS: readonly IntegrationEffect[] = ["reads", "changes", "sends"];

/** What a group's one button shows: every action it sets allowed, none, or how many. */
export type GroupState = {
  rule: "allow" | "ask" | "mixed";
  allowed: number;
  count: number;
};

/**
 * A group's rule over the actions its press sets that are on: an action
 * turned Off keeps its rule but shows Off, and one marked destructive keeps
 * its own rule, so neither makes the line read Mixed.
 */
export function groupState(actions: readonly IntegrationActionView[]): GroupState {
  const set = actions.filter((action) => !action.destructive && action.enabled);
  const allowed = set.filter((action) => action.rule === "allow").length;
  const rule = allowed === 0 ? "ask" : allowed === set.length ? "allow" : "mixed";
  return { rule, allowed, count: set.length };
}

export const INTEGRATION_GROUP_WORDS: Record<IntegrationEffect, () => string> = {
  reads: () => m.settingsIntegrationsGroupReads(),
  changes: () => m.settingsIntegrationsGroupChanges(),
  sends: () => m.settingsIntegrationsGroupSends(),
};
