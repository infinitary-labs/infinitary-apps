import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_RULE_WORDS,
  type IntegrationActionView,
  type IntegrationView,
} from "@shared/integrations";
import { useState } from "react";
import { Button } from "../design";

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

/** The line over such a connection's actions: Infinitary does not ask there, the place does. */
export function AskerLine({ integration }: { integration: IntegrationView }) {
  if (!integration.asker) return null;
  return (
    <p className="fm-integrations-asker-line" data-integration-asker-line={integration.id}>
      {m.settingsIntegrationsAskerLine({ asker: integration.asker })}
    </p>
  );
}

/** An action's rule button: a press moves it between Asks you and Always allowed. */
export function ActionRule({
  action,
  asker,
  onRule,
}: {
  action: IntegrationActionView;
  asker?: string;
  onRule: (name: string, allowed: boolean) => void;
}) {
  const words = ruleWords(action.rule, asker);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="fm-forges-state fm-integration-rule"
      data-integration-rule={action.rule}
      aria-label={`${action.label}: ${words}`}
      off={!action.enabled}
      note={
        !action.enabled
          ? m.settingsIntegrationsRuleOff()
          : asker
            ? m.settingsIntegrationsRuleNoteAsker({ asker })
            : m.settingsIntegrationsRuleNote()
      }
      onClick={() => action.enabled && onRule(action.name, action.rule !== "allow")}
    >
      {words}
    </Button>
  );
}

export type EveryRule = "allow" | "ask" | "reads";

/** Whether an on action already holds what a button of the Every action line sets. */
function holds(action: IntegrationActionView, rule: EveryRule): boolean {
  if (rule === "reads") return action.rule === (action.effect === "reads" ? "allow" : "ask");
  return action.rule === rule;
}

/**
 * The line over an open MCP server's actions (issue 496): one press sets every
 * action that is on, and Off actions stay as they are. Always allow all asks
 * twice, since it lets every on action run, changes and sends included, with
 * no question: the first press names how many it covers and how many of them
 * change or send, and Escape, or the focus leaving, takes it back.
 */
export function EveryAction({
  integration,
  settling,
  onRules,
}: {
  integration: IntegrationView;
  /** An action whose own press the core has not answered: neither its stored nor its pressed rule is settled. */
  settling?: (action: IntegrationActionView) => boolean;
  onRules: (rule: EveryRule, seen?: string) => void;
}) {
  const on = integration.actions.filter((action) => action.enabled);
  const changes = on.filter((action) => action.effect !== "reads").length;
  // The press that armed names these counts for this connection's actions as the person saw
  // them, so another count, another actions digest (a tool refresh) or another row takes the
  // arming back instead of saving a covering the person never read.
  const seen = integration.actionsRevision;
  const key = `${integration.id}:${seen ?? ""}:${on.length}:${changes}`;
  const [armedFor, setArmedFor] = useState<string | null>(null);
  // The subject changed (another row, digest or count): the confirmation the person gave is gone,
  // not hidden, so it cannot come back if the first subject does. Focus stays where it is.
  if (armedFor !== null && armedFor !== key) setArmedFor(null);
  const armed = armedFor === key;
  const setArmed = (next: boolean) => setArmedFor(next ? key : null);
  if (integration.kind !== "mcp" || integration.actions.length === 0) return null;
  const none = on.length === 0;
  const choices: { rule: EveryRule; label: string }[] = [
    { rule: "allow", label: m.settingsIntegrationsEveryAllow() },
    { rule: "ask", label: m.settingsIntegrationsEveryAsk() },
    { rule: "reads", label: m.settingsIntegrationsEveryReads() },
  ];
  return (
    <fieldset
      className="fm-integrations-every"
      aria-label={m.settingsIntegrationsEveryGroup({ name: integration.name })}
      data-integration-every={integration.id}
    >
      <span className="fm-integrations-every-label">{m.settingsIntegrationsEveryLabel()}</span>
      {choices.map(({ rule, label }) => {
        const set = !none && on.every((action) => holds(action, rule) && !settling?.(action));
        const asking = rule === "allow" && armed && !set;
        return (
          <Button
            key={rule}
            variant="ghost"
            size="sm"
            className="fm-integration-rule fm-integrations-every-button"
            data-integration-every-rule={rule}
            data-armed={asking || undefined}
            aria-pressed={set}
            disabled={none}
            off={set}
            onBlur={() => rule === "allow" && setArmed(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && asking) {
                event.stopPropagation();
                setArmed(false);
              }
            }}
            onClick={() => {
              if (rule === "ask") return onRules(rule);
              if (rule === "reads") return onRules(rule, seen);
              if (!armed) return setArmed(true);
              setArmed(false);
              onRules("allow", seen);
            }}
          >
            {label}
            {set && (
              <span className="fm-integrations-every-set">{m.settingsIntegrationsEverySet()}</span>
            )}
          </Button>
        );
      })}
      {armed && (
        <span className="fm-integrations-every-armed" role="status">
          {m.settingsIntegrationsEveryAllowArmed({ on: on.length, changes: formatNumber(changes) })}
        </span>
      )}
    </fieldset>
  );
}
