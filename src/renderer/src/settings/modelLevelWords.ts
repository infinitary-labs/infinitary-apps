import * as m from "@shared/i18n/messages.generated";
import type { Slot, SlotModelView } from "@shared/modelSlots";

/** What a level says of itself and how a typed name finds a model, for the window's board and the phones' pages. */

export const SLOT_HINT: Record<Slot, () => string> = {
  premium: m.settingsLevelsHintPremium,
  high: m.settingsLevelsHintHigh,
  medium: m.settingsLevelsHintMedium,
  low: m.settingsLevelsHintLow,
};

/**
 * What an empty level's work does instead. On demand is the one that never
 * falls lower on its own: an ask for it waits until an on demand model can
 * serve it or the captain starts it lower (docs/architecture.md §6, "Degradation").
 */
export const EMPTY_HINT: Record<Slot, () => string> = {
  premium: m.settingsLevelsEmptyPremium,
  high: m.settingsLevelsEmptyRunsOnMedium,
  medium: m.settingsLevelsEmptyRunsOnHigh,
  low: m.settingsLevelsEmptySimple,
};

/** How many unlisted models a search shows (design skill: ModelsBoard). */
export const BY_NAME_LIMIT = 12;

/**
 * Whether a row matches what was typed: every word, anywhere in the
 * provider, the label or the id - "opus 4.8" finds "Claude Opus 4.8".
 */
export function matchesQuery(model: SlotModelView, query: string): boolean {
  const haystack = `${model.providerLabel} ${model.label} ${model.id}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => haystack.includes(term));
}
