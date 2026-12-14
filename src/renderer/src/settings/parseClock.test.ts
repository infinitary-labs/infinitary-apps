import { describe, expect, it } from "vitest";
import { parseClock } from "./parseClock";

// The captain's choice on the Automation editor review finding: the time
// fields follow Infinitary's clock, so one field takes a time written on
// either clock and the schedule keeps `HH:MM`.
describe("a time typed in an Automation time field", () => {
  it("reads 24-hour and 12-hour writings as the schedule's HH:MM", () => {
    expect(parseClock("13:05")).toBe("13:05");
    expect(parseClock("1:05 PM")).toBe("13:05");
    expect(parseClock("1:05pm")).toBe("13:05");
    expect(parseClock("12:30 AM")).toBe("00:30");
    expect(parseClock("12:30 PM")).toBe("12:30");
    expect(parseClock("0905")).toBe("09:05");
    expect(parseClock("9")).toBe("09:00");
    expect(parseClock("7pm")).toBe("19:00");
  });

  it("refuses text that is no time of day", () => {
    for (const text of ["", "24:00", "7:60", "13 PM", "0 AM", "1:", "noon", "1:5"])
      expect(parseClock(text), text).toBeNull();
  });
});
