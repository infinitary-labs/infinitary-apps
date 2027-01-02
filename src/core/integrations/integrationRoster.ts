import { integrationRenameWords, integrationRule } from "@shared/integrations";
import type { McpPolicy } from "@shared/mcpPolicy";
import { SEVERAL_WORDS } from "./accounts";
import { APP_EVENTS, appEventSource } from "./appEvents";
import {
  type IntegrationActionSpec,
  type IntegrationAnswer,
  type IntegrationCaller,
  listedAction,
} from "./binding";
import type { IntegrationConnectionNames, IntegrationRow as Row } from "./connectionNames";
import { eventShown } from "./eventViews";
import { DENIED_TOOL_WORDS, heldFacts } from "./heldWords";
import { mcpToolDenied } from "./mcpLimits";
import { placeAsksWords } from "./placeAsks";
import type { IntegrationsServiceOptions } from "./serviceTypes";
import { type ConnectionUseOnGate, USE_ON_ROSTER_WORDS } from "./useOn";

/** The store's type by the method that makes it: an import of `ruleReads.ts` here would stop it inheriting the store's tests (docs/testing/integrations-service-owners.md). */
export type RuleReads = ReturnType<IntegrationsServiceOptions["store"]["ruleReads"]>;

/** What the roster reads of the integrations service, which owns the rows. */
export type RosterHost = {
  rows: () => Row[];
  find: (
    name: string,
    rows?: Row[],
    pinning?: boolean,
    caller?: IntegrationCaller,
  ) => Row | IntegrationAnswer;
  allowed: (row: Row, spec: IntegrationActionSpec, reads?: RuleReads) => boolean;
  mcpPolicy: () => McpPolicy;
};

/**
 * What the integrations tell an agent of themselves (docs/integrations.md,
 * "How the first mate reaches them" and "How a crewmate reaches them"): the
 * first mate's one line, the list of what a caller may reach, and one
 * integration shown whole.
 */
export class IntegrationRoster {
  constructor(
    private readonly options: Pick<IntegrationsServiceOptions, "store">,
    private readonly names: IntegrationConnectionNames,
    private readonly useOn: ConnectionUseOnGate,
    private readonly host: RosterHost,
  ) {}

  /**
   * The first mate's roster line for its context block: each integration's
   * name and who it is signed in as, and nothing of its actions, so an
   * integration nobody uses costs one name. Undefined with none.
   */
  rosterLine(): string | undefined {
    const rows = this.host.rows();
    if (rows.length === 0) return undefined;
    const useOns = rows.map((row) => this.useOn.view(row));
    const line = rows
      .map((row, index) => {
        const name = this.names.rowName(row);
        const useOn = useOns[index];
        const facts = [
          row.connection.account ? `signed in as ${row.connection.account}` : undefined,
          row.shared ? `connection ${row.ref}` : undefined,
          // i18n-exempt: words served to the first mate, which stay English
          useOn?.useOn || useOn?.useOnUnread ? "limited by Use on" : undefined,
          row.settings.paused === true ? "paused" : undefined,
          heldFacts(row.connection).heldWhy,
          row.settings.renamed ? integrationRenameWords(row.settings.renamed) : undefined,
          row.connection.health === "needs_reauth" ? "needs a sign-in again" : undefined,
        ].filter(Boolean);
        return facts.length > 0 ? `${name} (${facts.join(", ")})` : name;
      })
      .join("; ");
    const notes = [
      rows.some((row) => row.shared) ? SEVERAL_WORDS : undefined,
      useOns.some((useOn) => useOn.useOn || useOn.useOnUnread) ? USE_ON_ROSTER_WORDS : undefined,
    ].filter(Boolean);
    return notes.length > 0 ? `${line}. ${notes.join(" ")}` : line;
  }

  /**
   * Every integration a caller may reach, each action with its rule and the
   * input names it requires; the whole input shape is `show`'s. `keep` leaves
   * rows out of the one read, since each read of the rows tidies the rule files.
   */
  roster(keep: (row: Row) => boolean = () => true): Record<string, unknown>[] {
    const rows = this.host.rows().filter(keep);
    const [reads, policy] = [this.options.store.ruleReads(), this.host.mcpPolicy()];
    return [
      ...rows.map((row) => this.rosterEntry(row, reads, policy)),
      ...APP_EVENTS.map((source) => ({
        name: source.name,
        id: source.id,
        kind: "app",
        events: source.events.map((event) => event.name),
      })),
    ];
  }

  rosterEntry(
    row: Row,
    reads: RuleReads = this.options.store.ruleReads(),
    policy: McpPolicy = this.host.mcpPolicy(),
  ): Record<string, unknown> {
    const useOn = this.useOn.view(row);
    return {
      name: this.names.rowName(row),
      id: row.connection.id,
      connection: row.ref,
      kind: row.binding.kind,
      ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
      ...(row.connection.account ? { account: row.connection.account } : {}),
      ...(row.shared ? { several: SEVERAL_WORDS } : {}),
      ...(useOn.useOn || useOn.useOnUnread ? { useOn: USE_ON_ROSTER_WORDS } : {}),
      ...(row.binding.asksItself ? { asks: placeAsksWords(row.binding.asksItself.name) } : {}),
      health: row.connection.health,
      ...(row.settings.paused === true ? { paused: true } : {}),
      ...heldFacts(row.connection),
      actions: row.connection.actions.map((spec) => ({
        ...listedAction(
          spec,
          integrationRule(
            this.host.allowed(row, spec, reads),
            !row.settings.off?.includes(spec.name),
          ),
        ),
        ...(mcpToolDenied(policy, row.connection, spec) ? { denied: DENIED_TOOL_WORDS } : {}),
      })),
      ...(row.connection.events?.length
        ? { events: row.connection.events.map((event) => event.name) }
        : {}),
    };
  }

  /**
   * One integration's actions with what each does and its input's JSON Schema.
   * With a caller, a connection its Use on keeps from that caller is refused, naming the setting.
   */
  show(name: string, caller?: IntegrationCaller): Record<string, unknown> | IntegrationAnswer {
    const own = appEventSource(name);
    if (own)
      return {
        integration: own.name,
        id: own.id,
        kind: "app",
        about: "The app's own events: always there, with nothing to connect and no actions.",
        actions: [],
        events: own.events.map((spec) => eventShown(own.id, spec)),
      };
    const row = this.host.find(name, undefined, false, caller);
    if (!("connection" in row)) return row;
    const outside = caller && this.useOn.refused(caller, row);
    if (outside) return outside;
    const [reads, policy] = [this.options.store.ruleReads(), this.host.mcpPolicy()];
    return {
      integration: this.names.rowName(row),
      id: row.connection.id,
      connection: row.ref,
      kind: row.binding.kind,
      ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
      ...(row.connection.account ? { account: row.connection.account } : {}),
      ...(row.shared ? { several: SEVERAL_WORDS } : {}),
      health: row.connection.health,
      ...(row.settings.paused === true ? { paused: true } : {}),
      ...heldFacts(row.connection),
      ...(row.binding.asksItself ? { asks: placeAsksWords(row.binding.asksItself.name) } : {}),
      ...(row.connection.about ? { about: row.connection.about } : {}),
      actions: row.connection.actions.map((spec) => {
        const enabled = !row.settings.off?.includes(spec.name);
        return {
          name: spec.name,
          effect: spec.effect,
          rule: integrationRule(this.host.allowed(row, spec, reads), enabled),
          ...(mcpToolDenied(policy, row.connection, spec) ? { denied: DENIED_TOOL_WORDS } : {}),
          description: spec.offers ? `${spec.description} ${spec.offers}` : spec.description,
          input: spec.schema ?? spec.input.toJSONSchema(),
        };
      }),
      ...(row.connection.events?.length
        ? {
            events: row.connection.events.map((spec) => eventShown(row.connection.id, spec)),
          }
        : {}),
    };
  }
}
