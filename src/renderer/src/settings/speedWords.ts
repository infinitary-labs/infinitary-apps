import { type CrewSpeed, SPEED_NAMES } from "@shared/crewSpeed";
import * as m from "@shared/i18n/messages.generated";
import type { SlotModelView } from "@shared/modelSlots";
import { catalogEntry, type SpeedOffer, speedOfferFor } from "@shared/providers";

/** Each provider's cost line, by the catalog message its speed offer names. */
const COST_LINES: Record<SpeedOffer["costMessage"], () => string> = {
  codex: () => m.settingsSpeedCostCodex(),
  grok: () => m.settingsSpeedCostGrok(),
};

/** A model's speed choice as a person reads it, in the window and on the phones; null where its provider offers none. */
export function speedChoice(model: SlotModelView): {
  chosen: CrewSpeed;
  options: { speed: CrewSpeed; label: string; off: boolean }[];
  lines: string[];
} | null {
  const offer = speedOfferFor(model.provider);
  if (!offer) return null;
  const provider = catalogEntry(model.provider)?.name ?? model.providerLabel;
  const chosen = model.speed ?? "standard";
  const offered = model.speeds;
  const speeds: CrewSpeed[] = ["standard", ...offer.speeds];
  return {
    chosen,
    options: speeds.map((speed) => {
      const off = speed !== "standard" && !offered?.includes(speed);
      return {
        speed,
        off,
        label: !off
          ? SPEED_NAMES[speed]
          : chosen === speed
            ? m.settingsSpeedSavedUnavailable({ speed: SPEED_NAMES[speed] })
            : m.settingsSpeedUnavailable({ speed: SPEED_NAMES[speed] }),
      };
    }),
    lines: [
      COST_LINES[offer.costMessage](),
      m.settingsSpeedScope(),
      offer.availability === "replies"
        ? model.servedSpeed
          ? m.settingsSpeedLastServed({ provider, speed: SPEED_NAMES[model.servedSpeed] })
          : m.settingsSpeedRepliesUnknown({ provider })
        : offered
          ? m.settingsSpeedShared()
          : m.settingsSpeedUnknown(),
    ],
  };
}
