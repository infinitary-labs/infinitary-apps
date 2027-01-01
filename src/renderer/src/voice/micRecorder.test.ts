import { afterEach, expect, it, vi } from "vitest";

vi.mock("./prepareClip", () => ({
  ClipPreparer: class {
    prepare = vi.fn(async () => ({ samples: new Float32Array(), silent: true }));
    close = vi.fn();
    begin = vi.fn();
    push = vi.fn();
    cut = vi.fn(async () => ({ samples: new Float32Array(1), silent: false }));
  },
}));

import { MicRecorder } from "./micRecorder";
import { BEHIND_CUTS, FIRST_WORDS_CUTS } from "./recordingPieces";

/** The capture worklet's port of the latest recording, which a test sends frames through. */
let port: { onmessage: ((event: { data: Float32Array }) => void) | null };

/** Stands in for the browser's microphone and audio graph. */
function stubAudio() {
  const connect = vi.fn();
  const disconnect = vi.fn();
  const graphNode = () => ({ connect, disconnect });
  const close = vi.fn();
  const addModule = vi.fn(async () => {});
  const constructed = vi.fn();
  vi.stubGlobal(
    "AudioContext",
    class {
      sampleRate = 48000;
      destination = {};
      audioWorklet = { addModule };
      constructor(options: unknown) {
        constructed(options);
      }
      resume = vi.fn(async () => {});
      close = close;
      createMediaStreamSource = graphNode;
      createAnalyser = graphNode;
      createGain = () => ({ ...graphNode(), gain: { value: 1 } });
    },
  );
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      port = { onmessage: null };
      connect = connect;
      disconnect = disconnect;
      constructor() {
        port = this.port;
      }
    },
  );
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  return { constructed, addModule, getUserMedia, stop, close };
}

it("reuses a no-output context and loaded worklet, but releases the mic on every stop", async () => {
  const { constructed, addModule, getUserMedia, stop, close } = stubAudio();
  for (let i = 0; i < 2; i++) {
    const recorder = new MicRecorder();
    await recorder.start();
    recorder.beginCapture();
    const clip = recorder.endCapture();
    recorder.stop();
    expect((await clip).silent).toBe(true);
  }
  expect(constructed).toHaveBeenCalledExactlyOnceWith({ sinkId: { type: "none" } });
  expect(addModule).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
});

// #2389: words show while the person is still talking.
it("hands out a piece at a pause a few seconds in, and holds the next back while that one is transcribed", async () => {
  stubAudio();
  const recorder = new MicRecorder();
  let cuts = FIRST_WORDS_CUTS;
  const onPiece = vi.fn(() => {
    cuts = BEHIND_CUTS;
  });
  recorder.onPiece = onPiece;
  recorder.cuts = () => cuts;
  await recorder.start();
  recorder.beginCapture();
  /** Six seconds of talk at the microphone's 48 kHz, then a 0.3 s breath. */
  const sentence = () => {
    const send = (level: number, seconds: number) => {
      for (let sent = 0; sent < seconds * 48000; sent += 1024)
        port.onmessage?.({ data: new Float32Array(1024).fill(level) });
    };
    send(0.25, 6);
    send(0.002, 0.3);
  };
  sentence();
  expect(onPiece).toHaveBeenCalledTimes(1);
  sentence();
  expect(onPiece).toHaveBeenCalledTimes(1);
  cuts = FIRST_WORDS_CUTS;
  sentence();
  expect(onPiece).toHaveBeenCalledTimes(2);
  recorder.stop();
});

afterEach(() => vi.unstubAllGlobals());
