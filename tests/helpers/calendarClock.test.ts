import { describe, expect, it, vi } from "vitest";
import { calendarClock } from "./calendarClock";

const anchor = Date.UTC(2026, 11, 16, 12);
const hostDates = [Date.UTC(2027, 0, 1), Date.UTC(2027, 0, 31, 23, 59, 59)] as const;
const day = 24 * 60 * 60 * 1000;
const offsets = [0, 1, 1000, 60 * 60 * 1000, day];

describe("the runner calendar", () => {
  it("starts on the test date and advances by elapsed time, independently of the host calendar", () => {
    for (const hostDate of hostDates) {
      const host = new Proxy(Date, {
        get: (target, key, receiver) =>
          key === "now" ? () => hostDate : Reflect.get(target, key, receiver),
      });
      for (const uptime of [0, 5_000_001.25]) {
        let ticks = uptime;
        const clock = calendarClock(host, () => ticks);
        const calendar = clock.date;
        for (const offset of offsets) {
          ticks = uptime + offset;
          expect(calendar.now()).toBe(anchor + offset);
          expect(new calendar().getTime()).toBe(anchor + offset);
          expect(calendar()).toBe(new Date(anchor + offset).toString());
          expect(new calendar(hostDate).getTime()).toBe(hostDate);
        }
        const restore = clock.switchToRealCalendar();
        expect(calendar.now()).toBe(hostDate);
        expect(new calendar().getTime()).toBe(hostDate);
        restore();
        expect(calendar.now()).toBe(anchor + day);
      }
    }
  });

  it("allows a case to set its own time and restores the runner calendar afterward", () => {
    const now = Date.now;
    const realTimeout = globalThis.setTimeout;
    const boundary = hostDates[0];
    using _now = vi.spyOn(Date, "now").mockReturnValue(boundary);
    expect(Date.now()).toBe(boundary);
    expect(vi.getRealSystemTime()).not.toBe(boundary);
    _now.mockRestore();
    expect(Date.now).toBe(now);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(boundary);
      expect(new Date().toISOString()).toBe("2027-01-01T00:00:00.000Z");
      expect(globalThis.setTimeout).toBe(realTimeout);
    } finally {
      vi.useRealTimers();
    }
    expect(Date.now).toBe(now);
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("UTC");
  });
});
