import { READ_SPEED_MAX, READ_SPEED_MIN, READ_SPEED_STEP } from "@shared/preferences";
import { create } from "zustand";
import { useShellStore } from "../app/store";

/**
 * What the top bar's Read aloud button shares with the window's commands
 * (docs/read-aloud.md): the one place a change of speed is clamped, and the
 * ask that opens its pill on the voice list.
 */

/** The speed `by` steps faster or slower than now, within the reader's range. */
export function steppedReadSpeed(speed: number, by: 1 | -1): number {
  const next = speed + by * READ_SPEED_STEP;
  return Math.min(
    READ_SPEED_MAX,
    Math.max(READ_SPEED_MIN, Math.round(next / READ_SPEED_STEP) * READ_SPEED_STEP),
  );
}

export function nudgeReadSpeed(by: 1 | -1): void {
  const shell = useShellStore.getState();
  shell.setReadSpeed(steppedReadSpeed(shell.readSpeed, by));
}

/** Set while the Choose the reading voice command waits for the button to open its list. */
export const useVoiceListAsk = create<{ asked: boolean }>(() => ({ asked: false }));

export function openVoiceList(): void {
  useVoiceListAsk.setState({ asked: true });
}
