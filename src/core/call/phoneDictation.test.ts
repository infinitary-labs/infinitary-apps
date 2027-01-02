import { RecognizerError } from "@shared/voiceRecognizer";
import { describe, expect, it, vi } from "vitest";
import { PhoneDictation } from "./phoneDictation";

/** What the bounded orders (phoneDictation.bounded.test.ts) leave out: what the sound and the words hold. */

const sound = (samples: number, level = 3000) =>
  Buffer.from(new Int16Array(samples).fill(level).buffer).toString("base64");

function dictation(transcribe: () => Promise<string>) {
  const write = vi.fn(transcribe);
  const phone = new PhoneDictation({
    enabled: () => true,
    place: async () => "helper",
    modelReady: async () => true,
    ensureModel: async () => {},
    warmUp: async () => {},
    transcribe: write,
    tell: () => {},
  });
  return { phone, write };
}

describe("a phone's speech written on this computer", () => {
  it("gives no words for a silent piece or one Whisper only imagined, and the card's reason when it fails", async () => {
    const replies = ["Thank you.", "Ship it."];
    const { phone, write } = dictation(async () => {
      const reply = replies.shift();
      if (reply) return reply;
      throw new RecognizerError("no", "graphics-memory");
    });
    expect(await phone.piece(sound(1600, 0))).toEqual({ state: "words", words: "" });
    expect(write).not.toHaveBeenCalled();
    expect(await phone.piece(sound(1600))).toEqual({ state: "words", words: "" });
    expect(await phone.piece(sound(1600))).toEqual({ state: "words", words: "Ship it." });
    expect(await phone.piece(sound(1600))).toEqual({ state: "failed", why: "graphics-memory" });
  });
});
