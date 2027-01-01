import * as m from "@shared/i18n/messages.generated";
import type { IntegrationActionView, IntegrationView } from "@shared/integrations";
import { Button } from "../design";
import { ruleWords } from "./integrationWords";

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
  action: Pick<IntegrationActionView, "name" | "label" | "rule" | "enabled">;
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
