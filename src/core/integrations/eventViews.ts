import type { IntegrationEventView } from "@shared/integrations";
import type { IntegrationEventSpec } from "./binding";

export function eventView(spec: IntegrationEventSpec): IntegrationEventView {
  return {
    name: spec.name,
    label: spec.label,
    every: spec.every,
    ...(spec.filters
      ? {
          filters: spec.filters.map((field) => ({
            name: field.name,
            label: field.label,
            ...(field.defaultValue !== undefined ? { defaultValue: field.defaultValue } : {}),
          })),
        }
      : {}),
  };
}

export function eventShown(id: string, spec: IntegrationEventSpec): Record<string, unknown> {
  return {
    name: spec.name,
    label: spec.label,
    description: spec.description,
    ...(spec.filters ? { filters: spec.filters } : {}),
    // i18n-exempt: event schedules are served to model callers in English.
    looks: spec.every === 1 ? "every minute" : `every ${spec.every} minutes`,
    // i18n-exempt: the listening instruction is served to model callers in English.
    listen: `schedule_prompt on_event "${id}/${spec.name}": it runs as new ones arrive, their summaries at {{events}} in its prompt or after it`,
  };
}
