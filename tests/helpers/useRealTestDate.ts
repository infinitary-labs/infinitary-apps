import { currentTestCalendar } from "./calendarClock";

/** Return this from a test's beforeEach hook to restore the default after each case. */
export function useRealTestDate(reason: string): () => void {
  if (!reason.trim()) throw new Error("State why this test needs the real calendar.");
  return currentTestCalendar()?.switchToRealCalendar() ?? (() => {});
}
