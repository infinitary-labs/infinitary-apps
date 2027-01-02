import type { PhoneDictationAnswer } from "@shared/phoneDictation";
import { describe, expect, it } from "vitest";
import { PhoneDictation } from "./phoneDictation";

/**
 * Outside request #3449's approved plan, part 1 (docs/composer.md, "Words
 * spoken on a phone"): however the connection drops, each piece of a phone's
 * recording gives its words once, in order, never twice and never none. Every
 * order of events up to a bound runs on the real class, an order that reaches a
 * state already tried going no further; the phone is a model
 * that keeps each piece's sound until it has its words, as the phone apps do.
 */

type Budget = { pieces: number; drops: number; restarts: number; failures: number };
type Event = "cut" | "arrive" | "write" | "refuse" | "answer" | "drop" | "restart";

const settled = async () => {
  for (let turn = 0; turn < 40; turn++) await Promise.resolve();
};

const soundOf = (piece: number) =>
  Buffer.from(new Int16Array(4).fill((piece + 1) * 1000).buffer).toString("base64");

/** Plays `trace` from the start, and answers the state it reaches and what can happen there. */
async function play(budget: Budget, trace: readonly Event[]) {
  let { drops, restarts, failures } = budget;

  let writing: { done(words: string): void; failed(error: Error): void; piece: number } | undefined;
  /** How often each piece was written since the computer's app last started. */
  let written: number[] = [];
  const start = () =>
    new PhoneDictation({
      enabled: () => true,
      place: async () => "helper",
      modelReady: async () => true,
      ensureModel: async () => {},
      warmUp: async () => {},
      tell: () => {},
      transcribe: (sound) =>
        new Promise((done, failed) => {
          expect(writing, "two pieces written at once").toBeUndefined();
          writing = { done, failed, piece: Math.round((sound[0] ?? 0) * 32.768) - 1 };
        }),
    });
  let home = start();

  let cut = 0;
  const words: string[] = [];
  /** Requests and answers on the connection open now; a drop loses both. */
  let wire: { piece: number; from: number }[] = [];
  let asked: number[] = [];
  let answers: { piece: number; answer: PhoneDictationAnswer }[] = [];
  const send = (piece: number) => wire.push({ piece, from: words.length });
  const reconnect = () => {
    wire = [];
    asked = [];
    answers = [];
    for (let piece = words.length; piece < cut; piece++) send(piece);
  };

  const happen: Record<Event, () => void> = {
    cut: () => send(cut++),
    arrive: () => {
      const sent = wire.shift();
      if (!sent) return;
      const back = answers;
      asked.push(sent.piece);
      void home
        .piece("phone", { recording: "r", ...sent, pcm: soundOf(sent.piece) })
        .then((answer) => back.push({ piece: sent.piece, answer }));
    },
    write: () => {
      if (!writing) return;
      const { piece, done } = writing;
      writing = undefined;
      written[piece] = (written[piece] ?? 0) + 1;
      expect(written[piece], `piece ${piece} written again after ${trace}`).toBe(1);
      done(`piece ${piece}`);
    },
    refuse: () => {
      failures--;
      const { failed } = writing ?? {};
      writing = undefined;
      failed?.(new Error("The voice helper stopped working."));
    },
    answer: () => {
      const back = answers.shift();
      if (!back) return;
      asked.splice(asked.indexOf(back.piece), 1);
      if (back.answer.state === "failed") return void send(back.piece);
      expect(back.piece, `the words of piece ${back.piece} out of turn after ${trace}`).toBe(
        words.length,
      );
      words.push(back.answer.words);
    },
    drop: () => {
      drops--;
      reconnect();
    },
    restart: () => {
      restarts--;
      written = [];
      writing = undefined;
      home = start();
      reconnect();
    },
  };

  await settled();
  for (const event of trace) {
    happen[event]();
    await settled();
  }

  const all = Array.from({ length: budget.pieces }, (_, piece) => `piece ${piece}`);
  expect(words, `after ${trace}`).toEqual(all.slice(0, words.length));
  const can: Event[] = [];
  if (cut < budget.pieces) can.push("cut");
  if (wire.length) can.push("arrive");
  if (writing) can.push("write");
  if (writing && failures) can.push("refuse");
  if (answers.length) can.push("answer");
  const done = words.length === budget.pieces;
  expect(done || can.length > 0, `stuck with words missing after ${trace}`).toBe(true);
  if (cut && !done && drops) can.push("drop");
  if (cut && !done && restarts) can.push("restart");

  // Everything a later event can turn on, the computer's own record of the recording included.
  const kept = [...home["recordings"].values()].map((recording) => [
    recording.from,
    recording.writing,
    [...recording.pieces].map(([number, piece]) => [number, piece.words ?? null]).sort(),
  ]);
  const state = [drops, restarts, failures, cut, words, wire, asked, answers, written, kept];
  return { can, state: JSON.stringify([...state, writing?.piece ?? null]), done };
}

async function everyOrder(budget: Budget): Promise<{ states: number; ends: number }> {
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
  return { states: seen.size, ends };
}

describe("a phone's recording sent in pieces", () => {
  it("gives every piece's words once and in order, whatever drops, restarts or fails", async () => {
    const { states, ends } = await everyOrder({ pieces: 3, drops: 2, restarts: 1, failures: 1 });
    expect(states).toBeGreaterThan(1000);
    expect(ends).toBeGreaterThan(0);
  }, 30_000);
});
