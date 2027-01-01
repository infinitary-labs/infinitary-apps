import { CALL_AUDIO_IN_RATE } from "@shared/liveVoice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SPEAKERS_POLL_MS } from "./callAudio";
import { endCall, startCall, toggleMute, useCallStore } from "./callController";
import { microphoneOptions, useMicrophoneChoice } from "./callMicrophone";
import {
  BUILT_IN,
  clearCallStage,
  connectMicrophones,
  HEADSET,
  heardMicrophones,
  openMicrophone,
  playSpeakers,
  settled,
  stage,
  stubCallStage,
} from "./callTestKit";

/**
 * Issue 3512's expected behavior: "During a call, Infinitary follows the Mac's
 * input when it changes", "When the microphone in use goes away, the call
 * moves to the Mac's new input, or says it can no longer hear me", and "I can
 * choose a microphone".
 */

beforeEach(() => {
  stubCallStage();
  clearCallStage();
});
afterEach(async () => {
  endCall();
  await settled();
  useMicrophoneChoice.setState({ choice: null });
  useCallStore.setState({ problem: null });
  vi.unstubAllGlobals();
});

/** A pick as the program says it to every page. */
const pick = (label: string | null) =>
  useMicrophoneChoice.setState({ choice: label === null ? null : { id: `id of ${label}`, label } });

/** Lets the call open whatever it asked for. */
async function opened(): Promise<void> {
  await settled();
  openMicrophone();
  await settled();
}

async function onACall(): Promise<void> {
  void startCall();
  await settled();
  stage.computer.take();
  stage.computer.answer();
  await opened();
  playSpeakers();
  await new Promise((looked) => setTimeout(looked, SPEAKERS_POLL_MS));
  await settled();
  expect(useCallStore.getState().state).toBe("live");
}

/** The microphones held open, whether or not the call hears them. */
const held = () => stage.tracks.filter(({ live }) => live).map(({ device }) => device);

/** What the call shows of itself; the first is the call it began as. */
const shown = () => {
  const { state, callId, micLost } = useCallStore.getState();
  return { state, callId, micLost };
};
const HEARING = { state: "live", callId: "call-1", micLost: false };

describe("a live call on the computer's input", () => {
  it("moves to the new input when the computer's changes, and lets the old one go", async () => {
    await onACall();
    expect(heardMicrophones()).toEqual([BUILT_IN]);

    connectMicrophones(HEADSET, BUILT_IN);
    await settled();
    // Until the new one is open the old one carries the call, so no word falls between them.
    expect(heardMicrophones()).toEqual([BUILT_IN]);
    openMicrophone();
    await settled();
    expect(heardMicrophones()).toEqual([HEADSET]);
    expect(held()).toEqual([HEADSET]);
    expect(shown()).toEqual(HEARING);

    const before = stage.computer.spoken.length;
    for (const hear of stage.heard) hear(new Float32Array(CALL_AUDIO_IN_RATE / 10).fill(0.5));
    expect(stage.computer.spoken.length).toBe(before + 1);
  });

  it("moves to the input left when its microphone goes away", async () => {
    await onACall();
    connectMicrophones(HEADSET);
    await opened();
    expect(heardMicrophones()).toEqual([HEADSET]);
    expect(shown()).toEqual(HEARING);
  });

  it("says it cannot hear when no microphone is left, and hears again once one is connected", async () => {
    await onACall();
    connectMicrophones();
    await settled();
    expect(shown()).toEqual({ ...HEARING, micLost: true });

    connectMicrophones(HEADSET);
    await opened();
    expect(heardMicrophones()).toEqual([HEADSET]);
    expect(shown()).toEqual(HEARING);
  });

  it("keeps a microphone that still runs while the computer's list is empty for a moment", async () => {
    await onACall();
    // Chromium 150 on a Mac lists nothing for about 0.3 s as its sound service restarts.
    stage.inputs = [];
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
    await settled();
    expect(heardMicrophones()).toEqual([BUILT_IN]);
    expect(shown()).toEqual(HEARING);
  });

  it("keeps the microphone it has when the new input will not open", async () => {
    await onACall();
    connectMicrophones(HEADSET, BUILT_IN);
    await settled();
    stage.waiting.shift()?.reject(new Error("in use by another program"));
    await settled();
    expect(heardMicrophones()).toEqual([BUILT_IN]);
    expect(shown()).toEqual(HEARING);
  });

  it("tries again when the person unmutes, for a microphone that became free without a word", async () => {
    await onACall();
    connectMicrophones(HEADSET);
    // The old track's end and the changed list are looked at one after the other, and both are refused.
    for (let looks = 0; looks < 2; looks++) {
      await settled();
      stage.waiting.shift()?.reject(new Error("in use by another program"));
    }
    await settled();
    expect(shown()).toEqual({ ...HEARING, micLost: true });

    toggleMute();
    await settled();
    expect(stage.waiting).toEqual([]);
    toggleMute();
    await opened();
    expect(heardMicrophones()).toEqual([HEADSET]);
    expect(shown()).toEqual(HEARING);
  });

  it("lets go of a microphone that opens after the call ended", async () => {
    await onACall();
    connectMicrophones(HEADSET, BUILT_IN);
    await settled();
    endCall();
    openMicrophone();
    await settled();
    expect(stage.tracks.map(({ device }) => device)).toEqual([BUILT_IN, HEADSET]);
    expect(held()).toEqual([]);
  });
});

describe("a picked microphone", () => {
  it("carries the call from its start, whatever the computer's input does", async () => {
    pick(HEADSET);
    await onACall();
    expect(heardMicrophones()).toEqual([HEADSET]);
    connectMicrophones("Desk Microphone", BUILT_IN, HEADSET);
    await settled();
    expect(stage.waiting).toEqual([]);
    expect(heardMicrophones()).toEqual([HEADSET]);
  });

  it("takes over a call already on", async () => {
    await onACall();
    pick(HEADSET);
    await opened();
    expect(heardMicrophones()).toEqual([HEADSET]);
    expect(held()).toEqual([HEADSET]);
    pick(null);
    await opened();
    expect(heardMicrophones()).toEqual([BUILT_IN]);
    expect(shown()).toEqual(HEARING);
  });

  it("gives way to the computer's input while it is away, and takes over again once back", async () => {
    pick(HEADSET);
    await onACall();
    connectMicrophones(BUILT_IN);
    await opened();
    expect(heardMicrophones()).toEqual([BUILT_IN]);
    connectMicrophones(BUILT_IN, HEADSET);
    await opened();
    expect(heardMicrophones()).toEqual([HEADSET]);
  });
});

it("offers the computer's input by name, each microphone once, and a picked one that is away", () => {
  const options = (choice: Parameters<typeof microphoneOptions>[1]) =>
    microphoneOptions(stage.inputs, choice, (number) => `Device ${number}`);
  expect(options(null)).toEqual([
    { id: "", label: `System default: ${BUILT_IN}` },
    { id: `id of ${BUILT_IN}`, label: BUILT_IN },
    { id: `id of ${HEADSET}`, label: HEADSET },
  ]);
  expect(options({ id: "id of Desk Microphone", label: "Desk Microphone" }).at(-1)).toEqual({
    id: "id of Desk Microphone",
    label: "Desk Microphone (not connected)",
  });
});

/** What the maintainers' review of issue 3512's fix found: two inputs of one sound card name the wrong one. */
it("names the computer's input by its own entry where two microphones share a group", () => {
  const usual = (behind: string, ...labels: string[]) => {
    const inputs = [
      { deviceId: "default", groupId: "card", label: `Default - ${behind}` },
      { deviceId: "communications", groupId: "card", label: `Communications - ${behind}` },
      ...labels.map((label) => ({ deviceId: `id of ${label}`, groupId: "card", label })),
    ];
    return microphoneOptions(inputs, null, (number) => `Device ${number}`)[0]?.label;
  };
  const ARRAY = "Microphone Array (Realtek(R) Audio)";
  const JACK = "Headset Microphone (Realtek(R) Audio)";
  expect(usual(JACK, ARRAY, JACK)).toBe(`System default: ${JACK}`);
  expect(usual(ARRAY, ARRAY, JACK)).toBe(`System default: ${ARRAY}`);
  // One name may end another.
  expect(usual("Desk - Mic", "Mic", "Desk - Mic")).toBe("System default: Desk - Mic");
});

it("says a picked microphone is not connected only once the browser names the inputs", () => {
  const picked = { id: `id of ${HEADSET}`, label: HEADSET };
  // Chromium 150 lists one entry without an id or a name to a page that may read none.
  const unnamed = [{ deviceId: "", groupId: "", label: "" }];
  const last = (inputs: Parameters<typeof microphoneOptions>[0]) =>
    microphoneOptions(inputs, picked, (number) => `Device ${number}`).at(-1);
  expect(last(null)).toEqual(picked);
  expect(last(unnamed)).toEqual(picked);
  expect(last([])).toEqual({ ...picked, label: `${HEADSET} (not connected)` });
});
