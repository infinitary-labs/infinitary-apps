import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ListenRequest } from "@shared/voiceRecognizer";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { speech } from "../../../tests/helpers/speechReading";
import {
  createListenHandler,
  type LiveLibrary,
  type LiveRecognizer,
  type LiveTensor,
  loadLiveRecognizer,
} from "./liveRecognizer";
import { SpeechFeatures } from "./speechFeatures";

/**
 * Words while the person talks (docs/architecture.md section 8;
 * #2389 asks for words that keep up with the voice). The model is
 * 0.7 GB, so its three networks are stood in by what they really answered:
 * the tokens below are the pinned model's own for the LibriVox reading in
 * tests/fixtures/sound (README.md there), step by step.
 */

const BLANK = 13_087;
/** The lines of the model's token table that the reading uses. */
const TOKENS =
  "▁ 2, . 4, t 34, o 46, l 66, d 71, n 113, g 119, on 128, er 130, I 179, la 284, " +
  `▁by 305, ▁A 309, ▁her 452, ▁B 538, ck 550, ▁was 590, wo 1739, ▁H 2777, ▁birth 2921, <en-US> 2947, day 2974, <blk> ${BLANK}`;
/** The tokens each of the encoder's 20 passes over the reading gave, four steps to a pass, a blank ending each step. */
const _ = BLANK;
const PASSES = [
  ...Array.from({ length: 8 }, () => [_, _, _, _]),
  [2777, 130, _, _, 2921, _, _],
  [_, 2974, _, _, _],
  [_, 305, _, _, _],
  [309, 66, _, _, 119, 130, _, 113, _],
  [128, _, _, 538, 284, _, _],
  [550, _, 1739, _, 46, _, 71, _],
  [_, _, _, _],
  [_, _, _, _],
  [4, 2, 2947, _, _, 2, 179, 34, _, _],
  [590, _, _, _, 452, _],
  [_, 2921, _, _, _],
  [2974, _, _, _, _],
];

/** ONNX Runtime with the model's networks played back; `passes` keeps what each encoder pass was given and gave. */
function playback() {
  const passes: Array<{ given: Record<string, LiveTensor>; gave: Record<string, LiveTensor> }> = [];
  const answers = PASSES.flat();
  let written = BLANK;
  class Tensor {
    constructor(
      readonly type: string,
      readonly data: Float32Array | Int32Array | BigInt64Array,
      readonly dims: readonly number[],
    ) {}
  }
  const stepOf = (_: number, i: number) => i % 4;
  const empty = (dims: number[]) => new Tensor("float32", new Float32Array(1), dims);
  const networks: Record<
    string,
    (given: Record<string, LiveTensor>) => Record<string, LiveTensor>
  > = {
    encoder: (given) => {
      const gave = {
        // Each value says which of the pass's four steps it belongs to.
        outputs: new Tensor("float32", new Float32Array(4096).map(stepOf), [1, 1024, 4]),
        cache_last_channel_next: empty([1, 24, 56, 1024]),
        cache_last_time_next: empty([1, 24, 1024, 8]),
        cache_last_channel_next_len: empty([1]),
      };
      passes.push({ given, gave });
      return gave;
    },
    decoder: ({ targets }) => ({
      outputs: new Tensor("float32", Float32Array.from(targets?.data as Int32Array), [1, 640, 1]),
      prednet_lengths: empty([1]),
      states: empty([2, 1, 640]),
      "162": empty([2, 1, 640]),
    }),
    joiner: ({ encoder_outputs: sound, decoder_outputs: told }) => {
      // It hears one step at a time, beside the last token written.
      expect(new Set(sound?.data as Float32Array).size).toBe(1);
      expect(told?.data).toEqual(Float32Array.of(written));
      const token = answers.shift() ?? BLANK;
      if (token !== BLANK) written = token;
      const scores = new Float32Array(BLANK + 1);
      scores[token] = 1;
      return { outputs: new Tensor("float32", scores, [1, 1, 1, BLANK + 1]) };
    },
  };
  const library = {
    Tensor,
    InferenceSession: {
      create: async (path: string) => {
        const name = Object.keys(networks).find((network) => path.includes(network)) ?? "";
        return {
          outputNames: ["outputs", "prednet_lengths", "states", "162"],
          run: async (given: Record<string, LiveTensor>) => networks[name]?.(given) ?? {},
        };
      },
    },
  } as unknown as LiveLibrary;
  return { library, passes };
}

function modelFolder(): string {
  const dir = scratchDir("infinitary-live-model-");
  writeFileSync(join(dir, "tokens.txt"), `${TOKENS.replaceAll(", ", "\n")}\n`);
  return dir;
}

describe("the live model", () => {
  it("gives the words of a reading while it goes on, and the last ones at its end", async () => {
    const { library, passes } = playback();
    const stream = (await loadLiveRecognizer(modelFolder(), library))();
    const shown: string[] = [];
    for (let at = 0; at < speech.length; at += 1600)
      shown.push(await stream.push(speech.slice(at, at + 1600)));
    const shownAt = (seconds: number) => shown[Math.round(seconds * 10) - 1];
    // The reading's pause ends at 2.04 s, where "Her" starts.
    expect(shownAt(2.9)).toBe("");
    expect(shownAt(3)).toBe("Her birth");
    expect(shownAt(3.3)).toBe("Her birthday");
    expect(shownAt(4.6)).toBe("Her birthday by Algernon Blackwood");
    expect(shownAt(6)).toBe("Her birthday by Algernon Blackwood. It was her");
    // The language tag before "It" is no word, and the space beside it is one space.
    expect(await stream.end()).toBe("Her birthday by Algernon Blackwood. It was her birthday");
    expect(passes).toHaveLength(PASSES.length);
    // Each pass reads 41 frames, 32 of them new, laid out band after band.
    const frames = new SpeechFeatures().push(speech);
    const seventh = Float32Array.from(
      { length: 128 * 41 },
      (_, i) => frames[6 * 32 + (i % 41)]?.[Math.floor(i / 41)] ?? 0,
    );
    expect(passes[6]?.given.audio_signal).toMatchObject({ data: seventh, dims: [1, 128, 41] });
  });

  it("remembers one recording between passes, and starts the next from silence", async () => {
    const { library, passes } = playback();
    const open = await loadLiveRecognizer(modelFolder(), library);
    await open().push(speech.slice(0, 16_000));
    const caches = [
      ["cache_last_channel", "cache_last_channel_next"],
      ["cache_last_time", "cache_last_time_next"],
      ["cache_last_channel_len", "cache_last_channel_next_len"],
    ] as const;
    const [first, second] = passes;
    for (const [given, gave] of caches) expect(second?.given[given]).toBe(first?.gave[gave]);

    passes.length = 0;
    await open().push(speech.slice(0, 16_000));
    for (const [given] of caches) {
      const start = passes[0]?.given[given]?.data as Float32Array | BigInt64Array;
      expect(start.every((value) => Number(value) === 0)).toBe(true);
    }
  });
});

describe("the live model's requests", () => {
  /** A model that answers with the count of samples it heard, a stream at a time. */
  const counting: LiveRecognizer = () => {
    let heard = 0;
    return {
      push: async (samples) => {
        heard += samples.length;
        return `${heard}`;
      },
      end: async () => `all ${heard}`,
    };
  };
  const request = (id: number, samples: number, from: number, last = false): ListenRequest => ({
    id,
    type: "listen",
    audio: new Float32Array(samples),
    from,
    last,
  });
  const heard = (id: number, text: string) => ({ id, type: "heard", words: { text } });
  const lost = (id: number) => ({ id, type: "heard", words: { none: "lost" } });

  it("loads the model once, answers in order, and starts a new stream at each piece", async () => {
    const load = vi.fn(async () => counting);
    const listen = createListenHandler(load);
    const answers = await Promise.all([
      listen(request(1, 1600, 0)),
      listen(request(2, 1600, 1600)),
      listen(request(3, 427, 3200, true)),
      listen(request(4, 800, 0)),
      // Esc dropped that recording before its end, and the person talks again.
      listen(request(5, 1600, 0)),
    ]);
    expect(answers).toEqual([
      heard(1, "1600"),
      heard(2, "3200"),
      heard(3, "all 3627"),
      heard(4, "800"),
      heard(5, "1600"),
    ]);
    expect(load).toHaveBeenCalledOnce();
  });

  it("loads the model again for the next recording when a load failed", async () => {
    const load = vi.fn(async () => counting).mockRejectedValueOnce(new Error("out of memory"));
    const listen = createListenHandler(load);
    expect(await listen(request(1, 1600, 0))).toMatchObject({ type: "error" });
    expect(await listen(request(2, 1600, 0))).toEqual(heard(2, "1600"));
  });

  it("says a stream is lost rather than pass off its end as the whole of it", async () => {
    const listen = createListenHandler(async () => counting);
    // This process started again in the middle of a recording.
    expect(await listen(request(1, 1600, 4800))).toEqual(lost(1));
    // A sound went missing on the way.
    await listen(request(2, 1600, 0));
    expect(await listen(request(3, 1600, 3200))).toEqual(lost(3));
  });

  it("answers a failed pass with its error, and hears the next recording", async () => {
    const pass = vi.fn(async () => "fine");
    pass.mockRejectedValueOnce(new Error("bad allocation"));
    const listen = createListenHandler(async () => () => ({ push: pass, end: pass }));
    expect(await listen(request(1, 1600, 0))).toEqual({
      id: 1,
      type: "error",
      message: "bad allocation",
    });
    expect(await listen(request(2, 1600, 1600))).toEqual(lost(2));
    expect(await listen(request(3, 1600, 0))).toEqual(heard(3, "fine"));
  });
});
