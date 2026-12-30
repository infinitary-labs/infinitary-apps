import type { HeardWords } from "@shared/voice";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  listen: vi.fn<(audio: Float32Array, from: number, last: boolean) => Promise<HeardWords>>(),
}));
vi.mock("./whisperClient", () => ({ listenLive: fixture.listen }));

import { LiveWords } from "./liveWords";

/**
 * How a recording's sound reaches the live model (docs/architecture.md
 * section 8, "Words while the person talks"; #2389 asks for
 * words that keep up with the voice).
 */

/** The window's own rhythm: a tenth of a second at 16 kHz. */
const TENTH = 1600;
const flush = () => new Promise((settled) => setTimeout(settled, 0));

let answers: Array<(words: HeardWords) => void>;
const events = { heard: vi.fn(), ended: vi.fn() };

beforeEach(() => {
  answers = [];
  events.heard.mockReset();
  events.ended.mockReset();
  fixture.listen.mockReset().mockImplementation(() => new Promise((done) => answers.push(done)));
});

/** What was asked: the samples sent, those sent before them, and whether they end a piece. */
const asked = () =>
  fixture.listen.mock.calls.map(([audio, from, last]) => [audio.length, from, last]);

describe("a recording's sound on its way to the live model", () => {
  it("asks once at a time, and catches up with all the sound that came in meanwhile", async () => {
    const live = new LiveWords(events);
    for (let tenth = 0; tenth < 4; tenth++) live.push(new Float32Array(TENTH), false);
    expect(asked()).toEqual([[TENTH, 0, false]]);
    answers.shift()?.({ text: "fix" });
    await flush();
    expect(asked().slice(1)).toEqual([[3 * TENTH, TENTH, false]]);
    expect(events.heard).toHaveBeenCalledExactlyOnceWith(0, "fix", false);
  });

  it("keeps two pieces' sound apart, and counts the second one's from its own start", async () => {
    const live = new LiveWords(events);
    live.push(new Float32Array(TENTH), false);
    live.push(new Float32Array(427), true);
    live.push(new Float32Array(TENTH), false);
    for (const text of ["fix", "fix the row", "and"]) {
      answers.shift()?.({ text });
      await flush();
    }
    expect(asked()).toEqual([
      [TENTH, 0, false],
      [427, TENTH, true],
      [TENTH, 0, false],
    ]);
    expect(events.heard.mock.calls).toEqual([
      [0, "fix", false],
      [0, "fix the row", true],
      [1, "and", false],
    ]);
  });

  it("stops once it is more than ten seconds behind the voice", async () => {
    const live = new LiveWords(events);
    live.push(new Float32Array(TENTH), false);
    for (let tenth = 0; tenth < 100; tenth++) live.push(new Float32Array(TENTH), false);
    expect(events.ended).not.toHaveBeenCalled();
    live.push(new Float32Array(TENTH), false);
    expect(events.ended).toHaveBeenCalledExactlyOnceWith("lost");
    answers.shift()?.({ text: "late" });
    await flush();
    expect(events.heard).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(1);
  });

  it("ends when the model gives up or its process fails", async () => {
    const live = new LiveWords(events);
    live.push(new Float32Array(TENTH), false);
    answers.shift()?.({ none: "no-model" });
    await flush();
    fixture.listen.mockRejectedValueOnce(new Error("The voice helper stopped working."));
    const next = new LiveWords(events);
    next.push(new Float32Array(TENTH), false);
    await flush();
    expect(events.ended.mock.calls).toEqual([["no-model"], ["lost"]]);
  });
});
