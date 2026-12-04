import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHIME_GAP_SECONDS, chimeDue, playCardChime } from "./cardChime";

// INA-10, the captain's words: "play a sound anytime there is anything that is ready for me to review or need me to provide a response".
describe("the card chime", () => {
  const started: number[] = [];
  beforeEach(() => {
    started.length = 0;
    class Ctx {
      currentTime = 0;
      destination = {};
      resume = () => Promise.resolve();
      createGain = () => ({
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect: (next: unknown) => next,
      });
      createOscillator = () => ({
        frequency: { value: 0 },
        type: "",
        connect: (next: unknown) => next,
        start: (at: number) => started.push(at),
        stop() {},
      });
    }
    vi.stubGlobal("AudioContext", Ctx);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sounds once for arrivals inside one gap, and again after it", () => {
    playCardChime(() => 1000);
    expect(started).toHaveLength(2);
    playCardChime(() => 1000 + CHIME_GAP_SECONDS - 0.1);
    expect(started).toHaveLength(2);
    playCardChime(() => 1000 + CHIME_GAP_SECONDS);
    expect(started).toHaveLength(4);
  });

  it("is due only a full gap after the last one", () => {
    expect(chimeDue(10, 10 - CHIME_GAP_SECONDS)).toBe(true);
    expect(chimeDue(10, 9)).toBe(false);
  });
});
