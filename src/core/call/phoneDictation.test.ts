import { RecognizerError } from "@shared/voiceRecognizer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PhoneDictation } from "./phoneDictation";

/** What the bounded orders (phoneDictation.bounded.test.ts) leave out: the sound's own content, its bound and its end. */

const MINUTE = 60 * 16_000;
const sound = (samples: number, level = 3000) =>
  Buffer.from(new Int16Array(samples).fill(level).buffer).toString("base64");
const sent = (piece: number, pcm = sound(1600), from = 0) => ({ recording: "r", piece, from, pcm });

function dictation(transcribe: () => Promise<string>) {
  let enabled = true;
  const write = vi.fn(transcribe);
  const phone = new PhoneDictation({
    enabled: () => enabled,
    place: async () => "helper",
    modelReady: async () => true,
    ensureModel: async () => {},
    warmUp: async () => {},
    transcribe: write,
    tell: () => {},
  });
  const turnOff = () => {
    enabled = false;
    phone.switched();
  };
  return { phone, write, turnOff };
}

afterEach(() => void vi.useRealTimers());

describe("a phone's speech written on this computer", () => {
  it("gives no words for a silent piece or one Whisper only imagined, and the card's reason when it fails", async () => {
    const replies = ["Thank you.", "Ship it."];
    const { phone, write } = dictation(async () => {
      const reply = replies.shift();
      if (reply) return reply;
      throw new RecognizerError("no", "graphics-memory");
    });
    expect(await phone.piece("p", sent(0, sound(1600, 0)))).toEqual({ state: "words", words: "" });
    expect(write).not.toHaveBeenCalled();
    expect(await phone.piece("p", sent(1))).toEqual({ state: "words", words: "" });
    expect(await phone.piece("p", sent(2))).toEqual({ state: "words", words: "Ship it." });
    expect(await phone.piece("p", sent(3))).toEqual({ state: "failed", why: "graphics-memory" });
  });

  it("drops words still being written when Dictation goes off", async () => {
    let done = (_words: string) => {};
    const { phone, write, turnOff } = dictation(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    const answer = phone.piece("p", sent(0));
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    turnOff();
    done("Too late.");
    expect(await answer).toEqual({ state: "failed", why: "off" });
  });

  it("holds twenty minutes of one phone's sound, and always takes the piece the rest wait for", async () => {
    const { phone } = dictation(async () => "Words.");
    const clip = sound(2 * MINUTE);
    const waiting = Array.from({ length: 10 }, (_, at) => phone.piece("p", sent(at + 1, clip)));
    expect(await phone.piece("p", sent(11, clip))).toEqual({ state: "failed", why: "full" });
    expect(await phone.piece("p", sent(0, clip))).toEqual({ state: "words", words: "Words." });
    expect(new Set((await Promise.all(waiting)).map((one) => one.state))).toEqual(
      new Set(["words"]),
    );
  });

  it("forgets a recording nobody asks about for ten minutes, and writes a piece sent again after that", async () => {
    vi.useFakeTimers();
    const { phone, write } = dictation(async () => "Words.");
    await phone.piece("p", sent(0));
    const waiting = phone.piece("p", sent(2));
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await phone.piece("p", sent(0));
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(await waiting).toEqual({ state: "failed", why: "failed" });
    await phone.piece("p", sent(0));
    expect(write).toHaveBeenCalledTimes(2);
  });
});
