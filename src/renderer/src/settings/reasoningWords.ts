import * as m from "@shared/i18n/messages.generated";
import type { ReasoningPick, Slot, SlotModelView } from "@shared/modelSlots";
import { reasoningWord } from "@shared/reasoning";
import { levelList } from "./levelDrops";

export const REASONING_WORDS = {
  /** The reasoning choice that follows the level's own default. */
  get useLevelDefault() {
    return m.settingsReasoningAuto();
  },
} as const;
export function reasoningLabel(model: SlotModelView, slot: Slot) {
  return m.settingsReasoningLabel({
    provider: model.providerLabel,
    model: model.label,
    slot: levelList([slot]),
  });
}

/** What a model may be set to at one level, and what it is set to now, for the window's menu and the phones' page. */
export function reasoningChoice(
  model: SlotModelView,
  slot: Slot,
): {
  /** Absent follows the level's own default. */
  chosen?: ReasoningPick | undefined;
  offered: ReasoningPick[];
  /** The saved choice's words where the model no longer offers it. */
  unavailable?: string | undefined;
  /** What a model that offers no choice runs at. */
  fixed: string;
} {
  const capabilities = model.reasoningCapabilities;
  const saved = model.reasoning?.[slot];
  const chosen: ReasoningPick | undefined =
    saved?.persistent && saved.chosen === "max" ? "persistent" : saved?.chosen;
  // Persistent follows Max, only where an account's own list offers it (docs/model-lists.md).
  const offered: ReasoningPick[] = [
    ...(capabilities?.levels ?? []),
    ...(capabilities?.persistent ? (["persistent"] as const) : []),
  ];
  return {
    chosen,
    offered,
    unavailable:
      chosen && !offered.includes(chosen)
        ? m.settingsReasoningSavedUnavailable({ reasoning: pickWord(chosen) })
        : undefined,
    fixed: capabilities?.fixed
      ? reasoningWord({ level: capabilities.fixed })
      : m.settingsReasoningUnavailable(),
  };
}

export function pickWord(pick: ReasoningPick): string {
  return pick === "persistent"
    ? reasoningWord({ level: "max", persistent: true })
    : reasoningWord({ level: pick });
}
