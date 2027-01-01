import { CALL_TURNS_KEPT } from "@shared/callShare";
import {
  CALL_AUDIO_IN_RATE,
  CALL_AUDIO_OUT_RATE,
  WAKE_HUM_GAIN,
  WAKE_HUM_HZ,
} from "@shared/liveVoice";
import { loudness } from "../voice/callLevels";
import captureWorkletUrl from "../voice/captureWorklet.js?url";
import {
  microphones,
  useMicrophoneChoice,
  type WantedMicrophone,
  wantedMicrophones,
} from "./callMicrophone";
import type { Played } from "./callTurns";

/**
 * A call's audio in the window (docs/live-voice.md, "Audio"). The
 * microphone is opened with the browser's echo canceller on, and the voice
 * plays in this same window, so the canceller hears what it must take out
 * of the microphone: without it the voice hears itself and cuts itself off.
 * Speech lives only in these buffers and is never kept.
 */

/** How much speech one piece sent to the first mate's computer holds. */
const PIECE_MS = 100;
/**
 * How much silence follows the captain's last words once they mute. The
 * provider ends a turn when it hears the captain stop, so without it words
 * said just before a mute, or while the key is held, would wait unanswered
 * until the microphone opens again.
 */
export const MUTE_TAIL_MS = 1_000;

const samplesIn = (ms: number) => Math.round((CALL_AUDIO_IN_RATE * ms) / 1000);

/** Float samples in [-1, 1] as 16-bit little-endian PCM, base64. */
export function pcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** 16-bit little-endian PCM, base64, as float samples. */
export function base64Pcm16(pcm: string): Float32Array {
  const text = atob(pcm);
  const samples = new Float32Array(Math.floor(text.length / 2));
  for (let i = 0; i < samples.length; i++) {
    const value = text.charCodeAt(i * 2) | (text.charCodeAt(i * 2 + 1) << 8);
    samples[i] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return samples;
}

/**
 * What of the microphone leaves the window: pieces of the captain's speech
 * while the microphone is open, `MUTE_TAIL_MS` of silence after it closes,
 * then nothing. Nothing said while it is closed is in any piece.
 */
export class SpeechGate {
  private held: Float32Array[] = [];
  private heldSamples = 0;
  private tail = 0;
  private open: boolean;
  /** How loud the captain is now; 0 while the microphone is closed. */
  level = 0;

  constructor(
    private readonly send: (pcm: string) => void,
    open: boolean,
  ) {
    this.open = open;
  }

  setOpen(open: boolean): void {
    if (open === this.open) return;
    this.open = open;
    // Speech not sent yet when the captain mutes never leaves the window.
    this.held = [];
    this.heldSamples = 0;
    this.level = 0;
    this.tail = open ? 0 : samplesIn(MUTE_TAIL_MS);
  }

  hear(frame: Float32Array): void {
    if (!this.open) {
      if (this.tail <= 0) return;
      this.tail -= frame.length;
      this.keep(new Float32Array(frame.length));
      return;
    }
    this.level = loudness(frame);
    this.keep(frame);
  }

  private keep(frame: Float32Array): void {
    this.held.push(frame);
    this.heldSamples += frame.length;
    if (this.heldSamples < samplesIn(PIECE_MS)) return;
    const piece = new Float32Array(this.heldSamples);
    let at = 0;
    for (const part of this.held) {
      piece.set(part, at);
      at += part.length;
    }
    this.held = [];
    this.heldSamples = 0;
    this.send(pcm16Base64(piece));
  }
}

/**
 * The microphone for a call: 16 kHz mono pieces of about a tenth of a second.
 * The browser keeps a stream on the device it opened with, so the capture
 * follows the computer's input and the person's pick itself
 * (docs/live-voice/the-microphone.md).
 */
export class CallCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  /** The microphone `stream` was opened as (`WantedMicrophone.key`). */
  private key = "";
  private stopped = false;
  private looking = false;
  private lookAgain = false;
  private lost = false;
  private unfollow = () => {};
  private readonly gate: SpeechGate;

  /** The constraints the microphone opens with; the canceller is what keeps the voice from hearing itself. */
  static readonly constraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };

  /** `onLost` hears when the call has no microphone left to hear with, and when it has one again. */
  constructor(
    send: (pcm: string) => void,
    open = true,
    private readonly onLost?: (lost: boolean) => void,
  ) {
    this.gate = new SpeechGate((pcm) => {
      if (!this.stopped) send(pcm);
    }, open);
  }

  /** Muting, or opening the microphone again; it may come before the microphone has opened. */
  setOpen(open: boolean): void {
    this.gate.setOpen(open);
    if (open && this.lost) void this.look();
  }

  /** How loud the captain is now, 0 to 1. */
  get level(): number {
    return this.gate.level;
  }

  /**
   * Opens the microphone. A `stop` that comes while it opens is kept: the
   * browser answers after it, so each step that waited checks for it and
   * gives back what it was handed.
   */
  async start(): Promise<void> {
    try {
      const inputs = await microphones().catch(() => []);
      if (this.stopped) return;
      const wanted = wantedMicrophones(inputs, useMicrophoneChoice.getState().choice);
      // With none listed, the browser's own refusal says why the call cannot start.
      const opened = await this.open(wanted.length > 0 ? wanted : [{ id: null, key: "" }]);
      if (!opened) return;
      this.stream = opened.stream;
      this.key = opened.key;
      // Chromium resamples the microphone to the context's rate, so pieces need no resampling here.
      const ctx = new AudioContext({
        sampleRate: CALL_AUDIO_IN_RATE,
        sinkId: { type: "none" },
      } as AudioContextOptions);
      this.ctx = ctx;
      await ctx.audioWorklet.addModule(captureWorkletUrl);
      if (this.stopped) return this.release();
      const node = new AudioWorkletNode(ctx, "infinitary-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      node.port.onmessage = (event) => this.gate.hear(event.data as Float32Array);
      this.node = node;
      this.listen(ctx, node, opened.stream);
      // The node must reach the destination to run; the microphone is never played back.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute);
      mute.connect(ctx.destination);
      this.follow();
      await ctx.resume().catch(() => {});
    } catch (error) {
      const wasStopped = this.stopped;
      this.stop();
      if (!wasStopped) throw error;
    }
  }

  stop(): void {
    this.stopped = true;
    this.release();
  }

  /** Opens the first of `wanted` that opens, or throws the last refusal; null once stopped. */
  private async open(
    wanted: readonly WantedMicrophone[],
  ): Promise<{ stream: MediaStream; key: string } | null> {
    let refusal: unknown;
    for (const { id, key } of wanted) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...CallCapture.constraints,
            ...(id === null ? {} : { deviceId: { exact: id } }),
          },
          video: false,
        });
        if (!this.stopped) return { stream, key };
        for (const track of stream.getTracks()) track.stop();
        return null;
      } catch (error) {
        if (this.stopped) return null;
        refusal = error;
      }
    }
    throw refusal;
  }

  private listen(ctx: AudioContext, node: AudioWorkletNode, stream: MediaStream): void {
    this.source?.disconnect();
    this.source = ctx.createMediaStreamSource(stream);
    this.source.connect(node);
    // Fired when the device goes, never by this window's own stop.
    for (const track of stream.getTracks()) track.addEventListener("ended", () => void this.look());
  }

  private follow(): void {
    const look = () => void this.look();
    const { mediaDevices } = navigator;
    mediaDevices.addEventListener("devicechange", look);
    const unpick = useMicrophoneChoice.subscribe(look);
    this.unfollow = () => {
      mediaDevices.removeEventListener("devicechange", look);
      unpick();
    };
    // What changed while the microphone opened.
    look();
  }

  /** Moves to the microphone wanted now. One look at a time; what changes under it is looked at after it. */
  private async look(): Promise<void> {
    this.lookAgain = true;
    if (this.looking) return;
    this.looking = true;
    try {
      while (this.lookAgain && !this.stopped) {
        this.lookAgain = false;
        await this.move();
      }
    } finally {
      this.looking = false;
    }
  }

  private async move(): Promise<void> {
    const { ctx, node } = this;
    const inputs = await microphones().catch(() => null);
    if (this.stopped || !ctx || !node || !inputs) return;
    const wanted = wantedMicrophones(inputs, useMicrophoneChoice.getState().choice);
    const over = this.stream?.getTracks().every((track) => track.readyState === "ended") ?? true;
    if (!over && wanted[0]?.key === this.key) return;
    // One that runs gives way only to the one wanted, never to the next best.
    const opened = await this.open(over ? wanted : wanted.slice(0, 1)).catch(() => null);
    if (this.stopped) return;
    if (!opened) {
      // Chromium lists no input for a moment while its sound service restarts, so an empty list
      // alone never means a microphone that still runs is lost.
      if (over) this.setLost(true);
      return;
    }
    const before = this.stream;
    this.stream = opened.stream;
    this.key = opened.key;
    this.listen(ctx, node, opened.stream);
    for (const track of before?.getTracks() ?? []) track.stop();
    this.setLost(false);
  }

  private setLost(lost: boolean): void {
    if (lost === this.lost) return;
    this.lost = lost;
    this.onLost?.(lost);
  }

  private release(): void {
    this.unfollow();
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.source = null;
    this.node = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}

/** How often opening the speakers looks whether their first sound reached the device. */
export const SPEAKERS_POLL_MS = 10;
/**
 * The longest a call waits for its speakers to play before it says the call
 * could not start. The first sound of a new window took 0.3 seconds to reach
 * a Mac mini's speakers; a headset waking can take longer.
 */
export const SPEAKERS_WAIT_MS = 10_000;

/** The voice's speech, played in order as it comes, and cut when the captain talks over it. */
export class CallPlayback {
  private ctx: AudioContext | null = null;
  private heard: AnalyserNode | null = null;
  private samples = new Float32Array(0);
  private next = 0;
  private readonly playing = new Set<AudioBufferSourceNode>();
  /** The newest replies: where each piece starts in the context's time, how long it is, and when a cut stopped it. */
  private readonly replies = new Map<
    string,
    { pieces: { at: number; seconds: number }[]; cutAt?: number }
  >();

  /** `onQuiet` hears each time everything queued has played to its end; speech that was cut says nothing. */
  constructor(private readonly onQuiet?: () => void) {}

  /**
   * Opens the speakers' side of the call and starts the hum, and answers
   * whether the hum reached the sound device within `SPEAKERS_WAIT_MS`;
   * false too if the call stopped first. Chromium says a new context is
   * running before anything plays, and its output timestamp moves only once
   * sound reaches the device, so that is what this waits for. Playing
   * a reply opens the speakers too, if it comes first.
   */
  open(): Promise<boolean> {
    const { ctx } = this.output();
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return new Promise((resolve) => {
      let look: ReturnType<typeof setTimeout> | undefined;
      const done = (played: boolean) => {
        clearTimeout(look);
        clearTimeout(limit);
        resolve(played);
      };
      const limit = setTimeout(() => done(false), SPEAKERS_WAIT_MS);
      const check = () => {
        if (this.ctx !== ctx) done(false);
        else if ((ctx.getOutputTimestamp().contextTime ?? 0) > 0) done(true);
        else look = setTimeout(check, SPEAKERS_POLL_MS);
      };
      check();
    });
  }

  /** The context and the node every piece plays through, which measures what is heard. */
  private output(): { ctx: AudioContext; through: AnalyserNode } {
    const ctx = this.ctx ?? new AudioContext({ sampleRate: CALL_AUDIO_OUT_RATE });
    this.ctx = ctx;
    if (!this.heard) {
      this.heard = ctx.createAnalyser();
      this.heard.fftSize = 1024;
      this.heard.connect(ctx.destination);
      this.samples = new Float32Array(this.heard.fftSize);
      // Straight to the speakers, past the analyser: the call's meter shows the voice alone.
      const hum = ctx.createOscillator();
      hum.type = "sine";
      hum.frequency.value = WAKE_HUM_HZ;
      const level = ctx.createGain();
      level.gain.value = WAKE_HUM_GAIN;
      hum.connect(level);
      level.connect(ctx.destination);
      hum.start();
    }
    return { ctx, through: this.heard };
  }

  /** How loud the first mate is now, 0 to 1. */
  get level(): number {
    if (!this.heard || !this.speaking) return 0;
    this.heard.getFloatTimeDomainData(this.samples as Float32Array<ArrayBuffer>);
    return loudness(this.samples);
  }

  /** Plays a piece of speech; `reply` names the reply it belongs to, whose words follow its sound. */
  play(pcm: string, reply?: string): void {
    const samples = base64Pcm16(pcm);
    if (samples.length === 0) return;
    const { ctx, through } = this.output();
    const buffer = ctx.createBuffer(1, samples.length, CALL_AUDIO_OUT_RATE);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(through);
    const at = Math.max(ctx.currentTime, this.next);
    source.start(at);
    this.next = at + buffer.duration;
    if (reply !== undefined) {
      const held = this.replies.get(reply) ?? { pieces: [] };
      held.pieces.push({ at, seconds: buffer.duration });
      this.replies.set(reply, held);
      for (const old of [...this.replies.keys()].slice(0, -CALL_TURNS_KEPT))
        this.replies.delete(old);
    }
    this.playing.add(source);
    source.onended = () => {
      if (this.playing.delete(source) && !this.speaking) this.onQuiet?.();
    };
  }

  /** How much of `reply` was heard and how much of its sound came, in seconds; undefined before any came. */
  played(reply: string): Played | undefined {
    const held = this.replies.get(reply);
    if (!held || !this.ctx) return undefined;
    const now = Math.min(this.now(this.ctx), held.cutAt ?? Number.POSITIVE_INFINITY);
    let seconds = 0;
    let queued = 0;
    for (const piece of held.pieces) {
      seconds += Math.min(piece.seconds, Math.max(0, now - piece.at));
      queued += piece.seconds;
    }
    return { seconds, queued };
  }

  /** The moment of the context's time that the person hears now, which the device plays a little late. */
  private now(ctx: AudioContext): number {
    return ctx.currentTime - (ctx.outputLatency || 0);
  }

  /** Whether speech is still queued to play. */
  get speaking(): boolean {
    return this.playing.size > 0;
  }

  cut(): void {
    if (this.ctx) for (const held of this.replies.values()) held.cutAt ??= this.now(this.ctx);
    for (const source of this.playing) source.stop();
    this.playing.clear();
    this.next = 0;
  }

  stop(): void {
    this.cut();
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.heard = null;
  }
}
