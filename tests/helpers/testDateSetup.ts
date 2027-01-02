import { performance } from "node:perf_hooks";
import { vi } from "vitest";
import { installTestCalendar } from "./calendarClock";

const clock = installTestCalendar(performance.now.bind(performance));

globalThis.Date = clock.date;

const restoreKey = Symbol.for("infinitary.restoreTestCalendar");
const timers = vi as typeof vi & { [restoreKey]?: true };
if (!timers[restoreKey]) {
  const useRealTimers = vi.useRealTimers.bind(vi);
  vi.useRealTimers = () => {
    const result = useRealTimers();
    globalThis.Date = clock.date;
    return result;
  };
  timers[restoreKey] = true;
}
