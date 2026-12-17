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
    now += 1;
    voidGesture();
    let fresh = false;
    let pressedAt = now;
    const steps = 16 + (next() % 33);
    for (let step = 0; step < steps; step++) {
      now += 1 + (next() % 7000);
      if (fresh && now - pressedAt >= 5000) {
        active = false;
        fresh = false;
      }
      switch (next() % 3) {
        case 0:
          active = true;
          fresh = true;
          pressedAt = now;
          break;
        case 1:
          voidGesture();
          fresh = false;
          break;
        case 2:
          expect(takeGesture(), `sequence ${i}, step ${step}`).toBe(fresh);
          fresh = false;
          break;
      }
    }
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
