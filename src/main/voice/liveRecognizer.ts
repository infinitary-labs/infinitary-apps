import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ListenRequest, RecognizerResponse } from "@shared/voiceRecognizer";
import { FEATURE_BANDS, SpeechFeatures } from "./speechFeatures";

/**
 * Words while the person talks (docs/architecture.md section 8): NVIDIA's
 * Nemotron 3.5 streaming model on the processor. It keeps what it has heard
 * in its caches and reads only the new sound, a third of a second at a time,
 * so its cost never grows with the recording. Whisper reads the same sound
 * again for the words that stay.
 */

/** What the live recognizer uses of onnxruntime-node. */
export type LiveTensor = { data: unknown; dims: readonly number[] };
export type LiveSession = {
  outputNames: readonly string[];
  run: (feeds: Record<string, LiveTensor>) => Promise<Record<string, LiveTensor>>;
};
export type LiveLibrary = {
  Tensor: new (
    type: "float32" | "int32" | "int64",
    data: Float32Array | Int32Array | BigInt64Array,
    dims: number[],
  ) => LiveTensor;
  InferenceSession: {
    create: (path: string, options: Record<string, unknown>) => Promise<LiveSession>;
  };
};

// The exported model's own shapes, from its metadata.
/** Frames the encoder reads at once, and how many of them are new each time. */
const CHUNK_FRAMES = 41;
const CHUNK_SHIFT = 32;
const LAYERS = 24;
const LEFT_CONTEXT = 56;
const ENCODER_WIDTH = 1024;
const CONVOLUTION_CONTEXT = 8;
const DECODER_LAYERS = 2;
const DECODER_WIDTH = 640;
/** The prompt that has the model hear the language itself. */
const ANY_LANGUAGE = 101n;
/** The most tokens one encoder frame may give, so an odd sound cannot loop. */
const MAX_TOKENS_PER_FRAME = 10;
/** Silence after the last sample that brings the last word through the encoder. */
const TAIL = new Float32Array(16_000 * 0.8);

/** Two, so reading along leaves the rest of the processor to the person's work. */
const THREADS = 2;

/** One recording being read as it comes in. */
export type LiveStream = {
  /** Every word heard so far. */
  push: (samples: Float32Array) => Promise<string>;
  /** Every word, the last ones included. The stream ends. */
  end: () => Promise<string>;
};

/** The model, loaded: each stream it opens starts from silence. */
export type LiveRecognizer = () => LiveStream;

/**
 * Answers the sound of one recording at a time with its words so far. A
 * sound that does not follow the last one, as after this process started
 * again or another window took over, is answered as lost, since its words
 * alone would read as the whole recording.
 */
export function createListenHandler(
  load: () => Promise<LiveRecognizer>,
): (request: ListenRequest) => Promise<RecognizerResponse> {
  let model: LiveRecognizer | null = null;
  let stream: LiveStream | null = null;
  let heard = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const listen = async ({ id, audio, from, last }: ListenRequest): Promise<RecognizerResponse> => {
    try {
      // Kept only once it has loaded, so a failed load is tried again.
      model ??= await load();
      if (from === 0) {
        stream = model();
        heard = 0;
      }
      if (!stream || from !== heard) return { id, type: "heard", words: { none: "lost" } };
      heard += audio.length;
      let text = await stream.push(audio);
      if (last) {
        text = await stream.end();
        stream = null;
      }
      return { id, type: "heard", words: { text } };
    } catch (error) {
      stream = null;
      // i18n-exempt: a voice log line, never shown to a person
      const message = error instanceof Error ? error.message : String(error);
      return { id, type: "error", message };
    }
  };

  return (request) => {
    const next = queue.then(() => listen(request));
    queue = next;
    return next;
  };
}

/** Loads the model from its folder. */
export async function loadLiveRecognizer(
  dir: string,
  library: LiveLibrary,
): Promise<LiveRecognizer> {
  const { Tensor, InferenceSession } = library;
  const open = (file: string) =>
    InferenceSession.create(join(dir, file), {
      executionProviders: ["cpu"],
      intraOpNumThreads: THREADS,
      interOpNumThreads: 1,
      // Waiting threads sleep between steps instead of spinning on the processor.
      extra: { session: { intra_op: { allow_spinning: "0" } } },
    });
  const [encoder, decoder, joiner, table] = await Promise.all([
    open("encoder.int8.onnx"),
    open("decoder.int8.onnx"),
    open("joiner.int8.onnx"),
    readFile(join(dir, "tokens.txt"), "utf8"),
  ]);
  const words = tokenWords(table);
  const blank = words.length - 1;
  const zeros = (dims: number[]) =>
    new Tensor("float32", new Float32Array(dims.reduce((a, b) => a * b)), dims);

  return () => {
    const features = new SpeechFeatures();
    let frames: Float32Array[] = [];
    let text = "";
    let channel = zeros([1, LAYERS, LEFT_CONTEXT, ENCODER_WIDTH]);
    let time = zeros([1, LAYERS, ENCODER_WIDTH, CONVOLUTION_CONTEXT]);
    let channelLength: LiveTensor = new Tensor("int64", new BigInt64Array(1), [1]);
    let hidden = zeros([DECODER_LAYERS, 1, DECODER_WIDTH]);
    let cell = zeros([DECODER_LAYERS, 1, DECODER_WIDTH]);
    let predicted: LiveTensor | null = null;

    const predict = async (token: number) => {
      const out = await decoder.run({
        targets: new Tensor("int32", Int32Array.of(token), [1, 1]),
        target_length: new Tensor("int32", Int32Array.of(1), [1]),
        "states.1": hidden,
        "onnx::Slice_3": cell,
      });
      hidden = out[decoder.outputNames[2] as string] as LiveTensor;
      cell = out[decoder.outputNames[3] as string] as LiveTensor;
      return out[decoder.outputNames[0] as string] as LiveTensor;
    };

    const readChunk = async () => {
      const chunk = new Float32Array(FEATURE_BANDS * CHUNK_FRAMES);
      for (let frame = 0; frame < CHUNK_FRAMES; frame++) {
        const bands = frames[frame] as Float32Array;
        for (let band = 0; band < FEATURE_BANDS; band++)
          chunk[band * CHUNK_FRAMES + frame] = bands[band] as number;
      }
      frames = frames.slice(CHUNK_SHIFT);
      const heard = await encoder.run({
        audio_signal: new Tensor("float32", chunk, [1, FEATURE_BANDS, CHUNK_FRAMES]),
        length: new Tensor("int64", BigInt64Array.of(BigInt(CHUNK_FRAMES)), [1]),
        cache_last_channel: channel,
        cache_last_time: time,
        cache_last_channel_len: channelLength,
        prompt_index: new Tensor("int64", BigInt64Array.of(ANY_LANGUAGE), [1]),
      });
      channel = heard.cache_last_channel_next as LiveTensor;
      time = heard.cache_last_time_next as LiveTensor;
      channelLength = heard.cache_last_channel_next_len as LiveTensor;
      const encoded = heard.outputs as LiveTensor;
      const values = encoded.data as Float32Array;
      const steps = encoded.dims[2] as number;
      predicted ??= await predict(blank);
      for (let step = 0; step < steps; step++) {
        const at = new Float32Array(ENCODER_WIDTH);
        for (let i = 0; i < ENCODER_WIDTH; i++) at[i] = values[i * steps + step] as number;
        const sound = new Tensor("float32", at, [1, ENCODER_WIDTH, 1]);
        for (let n = 0; n < MAX_TOKENS_PER_FRAME; n++) {
          const scores = await joiner.run({ encoder_outputs: sound, decoder_outputs: predicted });
          const token = highest((scores.outputs as LiveTensor).data as Float32Array);
          if (token === blank) break;
          text += words[token];
          predicted = await predict(token);
        }
      }
    };

    const push = async (samples: Float32Array) => {
      frames.push(...features.push(samples));
      while (frames.length >= CHUNK_FRAMES) await readChunk();
      return text.replace(/ +/g, " ").trimStart();
    };
    return { push, end: () => push(TAIL) };
  };
}

function highest(scores: Float32Array): number {
  let best = 0;
  for (let i = 1; i < scores.length; i++)
    if ((scores[i] as number) > (scores[best] as number)) best = i;
  return best;
}

/** A tag naming the language heard, such as `<en-US>`, which is no word. */
const LANGUAGE_TAG = /^<[a-z]{2,3}(-[A-Z]{2})?>$/;

/** What each token writes, by its number: `▁` starts a word, and a language tag writes nothing. */
function tokenWords(table: string): string[] {
  const words: string[] = [];
  for (const line of table.split("\n")) {
    const split = line.lastIndexOf(" ");
    if (split < 0) continue;
    const token = line.slice(0, split);
    words[Number(line.slice(split + 1))] = LANGUAGE_TAG.test(token)
      ? ""
      : token.replaceAll("▁", " ");
  }
  return words;
}
