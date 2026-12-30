import { afterEach, expect, it, vi } from "vitest";
import type { PcmClip, PcmSound } from "./pcm.worker";
import { ClipPreparer } from "./prepareClip";

class FakeWorker {
  static last: FakeWorker;
  postMessage = vi.fn();
  terminate = vi.fn();
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
}

it("transfers each frame as it arrives and sends no clip-sized payload at release", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const preparer = new ClipPreparer(48000, 14400);
  const worker = FakeWorker.last;
  expect(worker.postMessage).toHaveBeenCalledWith(
    { type: "init", sampleRate: 48000, maxPreRoll: 14400 },
    [],
  );
  const frame = new Float32Array([1, 2, 3]);
  preparer.push(frame);
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "frame", frame }, [frame.buffer]);
  preparer.begin();
  const result = preparer.prepare();
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "end" }, []);
  const clip = { samples: new Float32Array([1, 4]), silent: false };
  worker.onmessage?.(new MessageEvent("message", { data: clip }));
  expect(await result).toBe(clip);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("the real worker owns pre-roll, resampling and silence, including empty clips", async () => {
  const ctx = { onmessage: null as unknown as (e: MessageEvent) => void, postMessage: vi.fn() };
  vi.stubGlobal("self", ctx);
  await import("./pcm.worker");
  const send = (data: import("./pcm.worker").PcmRequest) =>
    ctx.onmessage(new MessageEvent("message", { data }));
  send({ type: "init", sampleRate: 48000, maxPreRoll: 3 });
  send({ type: "frame", frame: new Float32Array([7, 8, 9]) });
  send({ type: "frame", frame: new Float32Array([1, 2, 3]) }); // Discards the older pre-roll.
  send({ type: "begin" });
  send({ type: "frame", frame: new Float32Array([4, 5, 6]) });
  send({ type: "end" });
  const clips = () => ctx.postMessage.mock.calls.filter(([message]) => "samples" in message);
  const [clip, transfer] = clips()[0] ?? [];
  expect([...clip.samples]).toEqual([1, 4]);
  expect(clip.silent).toBe(false);
  expect(transfer).toEqual([clip.samples.buffer]);
  send({ type: "begin" });
  send({ type: "end" });
  expect(clips()[1]?.[0].silent).toBe(true);
});

it("reports a worker startup failure instead of leaving the clip pending", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const preparer = new ClipPreparer(48000, 14400);
  const worker = FakeWorker.last;
  worker.onerror?.(
    Object.assign(new Event("error"), { message: "worker load failed" }) as ErrorEvent,
  );
  await expect(preparer.prepare()).rejects.toThrow("worker load failed");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(worker.postMessage).toHaveBeenCalledOnce(); // Configuration only, never an end request.
});

afterEach(() => vi.unstubAllGlobals());

// INF-12338's answer: a long recording is handed out in pieces while capture goes on.
it("the real worker posts each piece and goes on capturing, then posts the rest at release", async () => {
  const ctx = { onmessage: null as unknown as (e: MessageEvent) => void, postMessage: vi.fn() };
  vi.stubGlobal("self", ctx);
  vi.resetModules();
  await import("./pcm.worker");
  const send = (data: import("./pcm.worker").PcmRequest) =>
    ctx.onmessage(new MessageEvent("message", { data }));
  // At 16 kHz no resampling happens, so the samples come back as sent.
  send({ type: "init", sampleRate: 16000, maxPreRoll: 2 });
  send({ type: "frame", frame: new Float32Array([0.1, 0.2]) });
  send({ type: "begin" });
  send({ type: "frame", frame: new Float32Array([0.3, 0.4]) });
  send({ type: "cut" });
  send({ type: "frame", frame: new Float32Array([0.5, 0.6]) });
  send({ type: "end" });
  const pieces = ctx.postMessage.mock.calls.flatMap(([message]) =>
    "samples" in message ? [[...message.samples]] : [],
  );
  expect(pieces).toEqual([[0.1, 0.2, 0.3, 0.4].map(Math.fround), [0.5, 0.6].map(Math.fround)]);
});

// #2389 asks for words that keep up with the voice: the live model
// hears the capture as it goes, not at a piece's end.
it("the real worker posts the sound a tenth of a second at a time, and ends a piece's sound before its clip", async () => {
  const posted: Array<PcmClip | PcmSound> = [];
  const ctx = {
    onmessage: null as unknown as (e: MessageEvent) => void,
    postMessage: (message: PcmClip | PcmSound) => posted.push(message),
  };
  vi.stubGlobal("self", ctx);
  vi.resetModules();
  await import("./pcm.worker");
  const send = (data: import("./pcm.worker").PcmRequest) =>
    ctx.onmessage(new MessageEvent("message", { data }));
  /** The microphone's own frames of 1024, each sample its place in the recording over 48,000. */
  const frames = (from: number, count: number) => {
    for (let index = from; index < from + count; index++)
      send({
        type: "frame",
        frame: Float32Array.from({ length: 1024 }, (_, i) => (index * 1024 + i) / 48_000),
      });
  };
  send({ type: "init", sampleRate: 48_000, maxPreRoll: 14_400 });
  frames(0, 10);
  send({ type: "begin" });
  frames(10, 10);
  send({ type: "cut" });
  frames(20, 5);
  send({ type: "end" });

  const shape = posted.map((message) =>
    "sound" in message ? `${message.sound.length}${message.last ? " last" : ""}` : "clip",
  );
  // The pre-roll's two tenths at once, two more as they fill up, then what the cut leaves over.
  expect(shape).toEqual(["3200", "1600", "1600", "427 last", "clip", "1600", "107 last", "clip"]);
  // Laid end to end, a piece's sound is the clip Whisper reads.
  const sounds = posted.flatMap((message) => ("sound" in message ? [message] : []));
  const clips = posted.flatMap((message) => ("samples" in message ? [message] : []));
  const first = sounds.slice(0, 4).flatMap(({ sound }) => [...sound]);
  expect(first).toEqual([...(clips[0]?.samples ?? [])]);
  expect(sounds.slice(4).flatMap(({ sound }) => [...sound])).toEqual([
    ...(clips[1]?.samples ?? []),
  ]);
});

it("hears the capture as it goes without taking it for the piece asked for", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const onSound = vi.fn();
  const preparer = new ClipPreparer(48000, 14400, onSound);
  const worker = FakeWorker.last;
  const piece = preparer.cut();
  const sound = { sound: new Float32Array([1]), last: true };
  worker.onmessage?.(new MessageEvent("message", { data: sound }));
  expect(onSound).toHaveBeenCalledExactlyOnceWith(sound);
  const clip = { samples: new Float32Array([1, 4]), silent: false };
  worker.onmessage?.(new MessageEvent("message", { data: clip }));
  expect(await piece).toBe(clip);
});

it("answers cuts and the release in order, and ends the worker only after the last", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const preparer = new ClipPreparer(48000, 14400);
  const worker = FakeWorker.last;
  const first = preparer.cut();
  expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "cut" }, []);
  const last = preparer.prepare();
  const clip = (value: number) => ({ samples: new Float32Array([value]), silent: false });
  worker.onmessage?.(new MessageEvent("message", { data: clip(1) }));
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.onmessage?.(new MessageEvent("message", { data: clip(2) }));
  expect([...(await first).samples, ...(await last).samples]).toEqual([1, 2]);
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it("refuses a piece still unanswered when the recording closes, instead of leaving it pending", async () => {
  vi.stubGlobal("Worker", FakeWorker);
  const preparer = new ClipPreparer(48000, 14400);
  const piece = preparer.cut();
  preparer.close();
  await expect(piece).rejects.toThrow("The recording was closed.");
});
