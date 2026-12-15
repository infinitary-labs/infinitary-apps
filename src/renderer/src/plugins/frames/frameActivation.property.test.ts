import { afterEach, expect, it, vi } from "vitest";
import { takeGesture, voidGesture } from "./frameActivation";

// The approved panel actions require a fresh gesture for each native action.
it("accepts at most one action for each generated page activation", () => {
  let seed = 0x54a13;
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  let active = false;
  let now = 100;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("navigator", {
    userActivation: {
      get isActive() {
        return active;
      },
    },
    share: () => {
      active = false;
      return Promise.reject(new TypeError("Empty share"));
    },
  });

  for (let i = 0; i < 512; i++) {
    active = false;
    now += 10;
    voidGesture();
    active = true;
    now += 10;
    const voidFirst = (next() & 1) === 1;
    if (voidFirst) voidGesture();
    expect(takeGesture(), `activation ${i}`).toBe(!voidFirst);
    for (let retry = 0, attempts = 1 + (next() % 4); retry < attempts; retry++) {
      now += 1;
      expect(takeGesture(), `activation ${i}, later action ${retry}`).toBe(false);
    }
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
