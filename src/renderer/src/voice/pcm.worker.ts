import { framesToMono16k, isAudioSilent, mergeFloat32 } from "./voiceInput";

export type PcmRequest =
  | { type: "init"; sampleRate: number; maxPreRoll: number }
  | { type: "frame"; frame: Float32Array }
  | { type: "begin" }
  /** Posts the piece captured so far and goes on capturing the next one. */
  | { type: "cut" }
  | { type: "end" };
export type PcmClip = { samples: Float32Array; silent: boolean };
/** A piece's sound as it is captured, a tenth of a second at a time; `last` ends the piece. */
export type PcmSound = { sound: Float32Array; last: boolean };

const ctx = self as unknown as {
  onmessage: (event: MessageEvent<PcmRequest>) => void;
  postMessage(message: PcmClip | PcmSound, transfer: Transferable[]): void;
};
let sampleRate = 48000;
let maxPreRoll = 0;
let preRoll: Float32Array[] = [];
let preRollSamples = 0;
let capturing = false;
let captured: Float32Array[] = [];
/** Captured sound not posted as it came yet: less than a tenth of a second. */
let unposted: Float32Array = new Float32Array(0);

ctx.onmessage = ({ data }) => {
  switch (data.type) {
    case "init":
      sampleRate = data.sampleRate;
      maxPreRoll = data.maxPreRoll;
      break;
    case "frame":
      if (capturing) {
        captured.push(data.frame);
        postSound([data.frame]);
      } else {
        preRoll.push(data.frame);
        preRollSamples += data.frame.length;
        while (preRollSamples > maxPreRoll && preRoll.length > 0) {
          preRollSamples -= preRoll.shift()?.length ?? 0;
        }
      }
      break;
    case "begin":
      captured = [...preRoll];
      capturing = true;
      unposted = new Float32Array(0);
      postSound(preRoll);
      break;
    case "cut":
      post();
      break;
    case "end":
      capturing = false;
      post();
      preRoll = [];
      preRollSamples = 0;
      break;
  }
};

/** Posts every full tenth of a second, which is a whole number of samples at both rates. */
function postSound(frames: Float32Array[]): void {
  const sound = mergeFloat32([unposted, ...frames]);
  const full = sound.length - (sound.length % Math.round(sampleRate / 10));
  if (full > 0) postAt16k(sound.subarray(0, full), false);
  unposted = sound.slice(full);
}

function postAt16k(captured: Float32Array, last: boolean): void {
  const sound = framesToMono16k([captured], sampleRate);
  ctx.postMessage({ sound, last }, [sound.buffer]);
}

function post(): void {
  postAt16k(unposted, true);
  unposted = new Float32Array(0);
  const samples = framesToMono16k(captured, sampleRate);
  captured = [];
  ctx.postMessage({ samples, silent: isAudioSilent(samples) }, [samples.buffer]);
}
