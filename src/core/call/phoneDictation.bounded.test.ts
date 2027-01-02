import type { PhoneDictationAnswer } from "@shared/phoneDictation";
import { describe, expect, it } from "vitest";
import { PhoneDictation } from "./phoneDictation";

/**
 * Outside request #3449's approved plan, part 1 (docs/composer.md, "Words
 * spoken on a phone"): each piece of a phone's recording gives its words once
 * and in order, never twice and never none. Every order of events up to a bound
 * runs on the computer's real class, an order that reaches a state already
 * tried going no further. The phone and the speech helper are models: the phone
 * sends one piece at a time and again while it has no words for it, and the
 * helper writes one request at a time, in the order sent.
 */

type Budget = { pieces: number; drops: number; restarts: number; failures: number; offs: number };
type Event =
  | "send"
  | "arrive"
  | "download"
  | "write"
  | "fail"
  | "answer"
  | "drop"
  | "restart"
  | "off"
  | "on";
/** One request the computer took; `stopped` once the switch went off before its answer. */
type Asked = { piece: number; stopped: boolean; lost: boolean };

const settled = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
};

const soundOf = (piece: number) =>
  Buffer.from(new Int16Array(4).fill((piece + 1) * 1000).buffer).toString("base64");

/** Plays `trace` from the start, and answers the state it reaches and what can happen there. */
async function play(budget: Budget, trace: readonly Event[]) {
  let { drops, restarts, failures, offs } = budget;
  let enabled = true;
  let ready = false;
  let downloads: { done(): void; failed(error: Error): void }[] = [];
  let writing: { done(words: string): void; failed(error: Error): void; piece: number }[] = [];
  const start = () =>
    new PhoneDictation({
      enabled: () => enabled,
      place: async () => "helper",
      modelReady: async () => ready,
      ensureModel: () => new Promise((done, failed) => downloads.push({ done, failed })),
      warmUp: async () => {},
      tell: () => {},
      transcribe: (sound) =>
        new Promise((done, failed) =>
          writing.push({ done, failed, piece: Math.round((sound[0] ?? 0) * 32.768) - 1 }),
        ),
    });
  let home = start();

  const words: string[] = [];
  /** What the connection open now carries; a drop loses it. */
  let wire: number | undefined;
  let answer: PhoneDictationAnswer | undefined;
  let waiting = false;
  let asked: Asked[] = [];
  /** Answers other than off to a piece sent before the switch went off. */
  const outlived: PhoneDictationAnswer[] = [];
  const disconnect = () => {
    wire = undefined;
    answer = undefined;
    waiting = false;
    for (const one of asked) one.lost = true;
  };

  const happen: Record<Event, () => void> = {
    send: () => {
      waiting = true;
      wire = words.length;
    },
    arrive: () => {
      const one: Asked = { piece: wire ?? -1, stopped: !enabled, lost: false };
      wire = undefined;
      asked.push(one);
      const from = home;
      void home.piece(soundOf(one.piece)).then((got) => {
        if (from !== home) return;
        asked.splice(asked.indexOf(one), 1);
        if (one.stopped && !(got.state === "failed" && got.why === "off")) outlived.push(got);
        if (!one.lost) answer = got;
      });
    },
    download: () => {
      ready = true;
      for (const one of downloads.splice(0)) one.done();
    },
    write: () => {
      const one = writing.shift();
      one?.done(`piece ${one.piece}`);
    },
    fail: () => {
      failures--;
      const failing = downloads.length ? downloads.splice(0) : writing.splice(0);
      for (const one of failing) one.failed(new Error("It stopped working."));
    },
    answer: () => {
      if (answer?.state === "words") words.push(answer.words);
      answer = undefined;
      waiting = false;
    },
    drop: () => {
      drops--;
      disconnect();
    },
    restart: () => {
      restarts--;
      disconnect();
      asked = [];
      downloads = [];
      writing = [];
      home = start();
    },
    off: () => {
      offs--;
      enabled = false;
      for (const one of asked) one.stopped = true;
      home.switched();
    },
    on: () => {
      enabled = true;
      home.switched();
    },
  };

  for (const event of trace) {
    happen[event]();
    await settled();
  }

  expect(outlived, `written past an Off after ${trace}`).toEqual([]);
  const all = Array.from({ length: budget.pieces }, (_, piece) => `piece ${piece}`);
  expect(words, `after ${trace}`).toEqual(all.slice(0, words.length));
  const done = words.length === budget.pieces;
  const can: Event[] = [];
  if (!done && !waiting) can.push("send");
  if (wire !== undefined) can.push("arrive");
  if (downloads.length) can.push("download");
  if (writing.length) can.push("write");
  if (answer) can.push("answer");
  expect(done || can.length > 0, `a piece never answered after ${trace}`).toBe(true);
  if (failures && (downloads.length || writing.length)) can.push("fail");
  if (!done && drops) can.push("drop");
  if (!done && restarts) can.push("restart");
  if (!done && enabled && offs) can.push("off");
  if (!enabled) can.push("on");

  // Everything a later event can turn on; each request's `stopped` stands for what the computer knows of it.
  const state = [drops, restarts, failures, offs, enabled, ready, words, wire ?? null, waiting];
  const held = [answer ?? null, asked, downloads.length, writing.map((one) => one.piece)];
  return { can, state: JSON.stringify([...state, ...held]), done };
}

describe("a phone's recording sent in pieces", () => {
  it("gives every piece's words once and in order, whatever drops, restarts, fails or is switched off", async () => {
    const budget = { pieces: 3, drops: 2, restarts: 1, failures: 1, offs: 1 };
    const seen = new Set<string>();
    const left: Event[][] = [[]];
    let ends = 0;
    for (let trace = left.pop(); trace; trace = left.pop()) {
      const { can, state, done } = await play(budget, trace);
      if (seen.has(state)) continue;
      seen.add(state);
      if (done) ends++;
      for (const event of can) left.push([...trace, event]);
    }
    expect(seen.size).toBeGreaterThan(1000);
    expect(ends).toBeGreaterThan(0);
  }, 30_000);
});
