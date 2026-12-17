import type { WaitingCounts } from "../core/waitingCounts";
import { currentDirection } from "../shared/i18n/current";
import { formatNumber } from "../shared/i18n/format";
import * as m from "../shared/i18n/messages.generated";
import type { NotchReadout } from "./notchOverlayPage";

function age(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return m.recordAgeShortNow();
  if (minutes < 60) return m.recordAgeShortMinutes({ minutes: formatNumber(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return m.recordAgeShortHours({ hours: formatNumber(hours) });
  return m.recordAgeShortDays({ days: formatNumber(Math.floor(hours / 24)) });
}

export function notchReadout(counts: WaitingCounts, now = Date.now()): NotchReadout {
  const { decisions, notes, attention, oldestDecision, oldestNote } = counts;
  const at = oldestDecision ?? oldestNote;
  return {
    decisions: decisions ? formatNumber(decisions, { useGrouping: false }) : "",
    notes: notes ? formatNumber(notes, { useGrouping: false }) : "",
    attention: attention ? formatNumber(attention) : "",
    label: attention
      ? m.uiCardKindAttention()
      : decisions
        ? m.trayOldestDecision()
        : m.trayOldestNote(),
    value: attention ? formatNumber(attention) : at === undefined ? "" : age(at, now),
    direction: currentDirection(),
  };
}
