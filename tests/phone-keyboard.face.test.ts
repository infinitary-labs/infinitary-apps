import { afterEach, describe, expect, it, vi } from "vitest";
import { PhoneFaceLooks } from "./helpers/phoneKeyboard";

afterEach(() => vi.useRealTimers());

// coreauthd's own lines on an iOS 27.0 iPhone 16: a known face's look, then the next prompt's.
const coreauthd = (time: string, eventMessage: string) => ({
  processImagePath: "/System/Library/Frameworks/LocalAuthentication.framework/Support/coreauthd",
  timestamp: `2027-01-01 ${time}-0800`,
  eventMessage,
});
const firstBegan = coreauthd(
  "23:46:24.988000",
  "MechanismPearl[2](run)(par:4) state has changed to 2 on <BKMatchPearlOperation: 0x1020a5b80>",
);
const firstEnded = coreauthd(
  "23:46:35.658000",
  "MechanismPearl[2](run)(par:4) will stop biometric operation: <BKMatchPearlOperation: 0x1020a5b80>",
);
const nextStarting = coreauthd("23:46:42.536000", "MechanismPearl[6](par:8) starting");
const nextBegan = coreauthd(
  "23:46:42.537000",
  "MechanismPearl[6](run)(par:8) state has changed to 2 on <BKMatchPearlOperation: 0x1020a6800>",
);

const asking = (looks: PhoneFaceLooks) => {
  const answer = { looking: false };
  const read = looks.looking().then(() => {
    answer.looking = true;
  });
  return { answer, read };
};

describe("the Face ID prompt an unknown face waits for (INF-22671)", () => {
  it("answers only once this prompt looks, never for an earlier look that ended", async () => {
    vi.useFakeTimers();
    const looks = new PhoneFaceLooks();
    looks.receive(firstBegan);
    looks.receive(firstEnded);
    const { answer, read } = asking(looks);
    looks.receive(nextStarting);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(answer.looking).toBe(false);
    looks.receive(nextBegan);
    await read;
    // A prompt already looking answers at once.
    await looks.looking();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reads the kept log until it holds the look the live stream dropped", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-01T23:46:41.000-08:00"));
    const kept = [
      [firstBegan, firstEnded],
      [firstBegan, firstEnded, nextBegan],
    ];
    const recover = vi.fn(async (_since: number, _signal: AbortSignal) => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return kept.shift() ?? [];
    });
    const { answer, read } = asking(new PhoneFaceLooks(recover));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(answer.looking).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    await read;
    expect(recover).toHaveBeenCalledTimes(2);
    expect(recover).toHaveBeenLastCalledWith(
      Date.parse("2027-01-01T23:45:41.000-08:00"),
      expect.any(AbortSignal),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails, saying so, when no prompt looks", async () => {
    vi.useFakeTimers();
    const looks = new PhoneFaceLooks(async () => {
      throw new Error("log show exited with 1");
    });
    const read = expect(looks.looking()).rejects.toThrow(
      "No Face ID prompt started looking; the simulator's kept log could not be read: log show exited with 1",
    );
    await vi.runAllTimersAsync();
    await read;
  });
});
