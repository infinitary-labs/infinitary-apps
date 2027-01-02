import { FACT_GAP } from "@shared/factGap";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { levelWordInSentence } from "@shared/levelWords";
import { type ModelSlotsView, SLOTS, type Slot, type SlotModelView } from "@shared/modelSlots";
import type { RoutingSettings } from "@shared/quota";
import { allowanceProviderOf, servedModelKey } from "@shared/quota";
import { MODELS_WORDS } from "./modelsWords";

/** The models tried first and what the Models section says of them all, for the window and the phones. */

type ModelRef = { provider: string; id: string };

export function isPinned(routing: RoutingSettings | null, model: ModelRef): boolean {
  return routing?.pins.some((pin) => servedModelKey(pin) === servedModelKey(model)) ?? false;
}

/** The whole routing setting with this model's pin put on or taken off. */
export function withPinToggled(routing: RoutingSettings, model: ModelRef): RoutingSettings {
  const pins = isPinned(routing, model)
    ? routing.pins.filter((pin) => servedModelKey(pin) !== servedModelKey(model))
    : [
        ...routing.pins,
        { provider: allowanceProviderOf(model.provider) ?? model.provider, id: model.id },
      ];
  return { ...routing, pins };
}

/** The pins saved and off since an upgrade, each once. */
export function dormantPinsOf(routing: RoutingSettings | null): ModelRef[] {
  return [
    ...new Map((routing?.dormantPins ?? []).map((pin) => [servedModelKey(pin), pin])).values(),
  ];
}

/** In the order routing tries them: the first that can take the work wins. */
export function alwaysUsed(
  routing: RoutingSettings | null,
  models: readonly SlotModelView[],
): SlotModelView[] {
  return (routing?.pins ?? []).flatMap((pin) => {
    const model = models.find((row) => servedModelKey(row) === servedModelKey(pin));
    return model ? [model] : [];
  });
}

/** The Models section in one line: how many models each level holds, are off, pinned and new. */
export function modelsSummary(
  slots: ModelSlotsView | null,
  routing: RoutingSettings | null,
): string {
  if (slots?.usingDefaults) return MODELS_WORDS.startingLevelsSummary;
  const models = slots?.models ?? [];
  const inLevel = (slot: Slot) => models.filter((model) => model.slots.includes(slot)).length;
  const notInUse = models.filter((model) => model.slots.length === 0).length;
  const pinned = alwaysUsed(routing, models).length;
  const newCount = models.filter((model) => model.isNew).length;
  return [
    ...SLOTS.map((slot) =>
      inLevel(slot) > 0 ? `${levelWordInSentence(slot)} ${inLevel(slot)}` : "",
    ),
    notInUse > 0 ? m.settingsModelsSummaryNotInUse({ count: formatNumber(notInUse) }) : "",
    pinned ? m.settingsModelsSummaryAlwaysUse({ count: formatNumber(pinned) }) : "",
    newCount ? m.settingsModelsSummaryNew({ count: formatNumber(newCount) }) : "",
  ]
    .filter(Boolean)
    .join(FACT_GAP);
}
