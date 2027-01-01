import type { MicrophoneChoice } from "@shared/callMicrophone";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useState } from "react";
import { create } from "zustand";

/**
 * Which microphone a call listens to (docs/live-voice/the-microphone.md):
 * the computer's input, or the one the person picked in the call's row or in
 * Settings.
 */

/** The microphone picked for calls on this computer, or null for the computer's input. */
export const useMicrophoneChoice = create<{ choice: MicrophoneChoice | null }>(() => ({
  choice: null,
}));

/**
 * Reads the pick this computer's program keeps, then follows it: another page
 * may pick for the call this one holds. A program that cannot answer leaves
 * the computer's input.
 */
export async function followMicrophoneChoice(): Promise<void> {
  const take = (choice: MicrophoneChoice | null) => useMicrophoneChoice.setState({ choice });
  try {
    const { voice } = window.infinitary;
    voice.onMicrophone(take);
    take(await voice.microphone());
  } catch {
    // Never the reason the window fails to start.
  }
}

/** Every page, this one too, takes the pick once the program says it back, so no two pages differ. */
export function pickMicrophone(choice: MicrophoneChoice | null): void {
  void window.infinitary.voice.pickMicrophone(choice).catch(() => {});
}

/** The browser's stand-in for whichever input the computer uses now. */
const DEFAULT_ID = "default";
/** Its stand-ins, which name no device of their own; Windows has the second. */
const STAND_INS = new Set(["", DEFAULT_ID, "communications"]);

type Input = Pick<MediaDeviceInfo, "deviceId" | "groupId" | "label">;

export async function microphones(): Promise<Input[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === "audioinput");
}

/** A microphone to open: `id` null opens the computer's input. */
export type WantedMicrophone = {
  id: string | null;
  /** Differs whenever the device behind it does: the computer's input keeps its id as it moves. */
  key: string;
};

const wanted = (id: string | null, { deviceId, groupId, label }: Input): WantedMicrophone => ({
  id,
  key: JSON.stringify([deviceId, groupId, label]),
});

/** The microphones a call tries, best first: the picked one while it is connected, then the computer's input. */
export function wantedMicrophones(
  inputs: readonly Input[],
  choice: MicrophoneChoice | null,
): WantedMicrophone[] {
  const picked = inputs.find(({ deviceId }) => deviceId === choice?.id);
  const usual = inputs.find(({ deviceId }) => deviceId === DEFAULT_ID) ?? inputs[0];
  return [
    ...(picked ? [wanted(picked.deviceId, picked)] : []),
    ...(usual ? [wanted(null, usual)] : []),
  ];
}

/** The value a list of microphones holds for the computer's input. */
export const COMPUTER_INPUT = "";

/**
 * The microphone the default entry stands for, by the name Chromium ends its
 * label with ("Default - USB Headset"). Never by group: on Windows the inputs
 * of one sound card can share one. The longest match wins, since one name may
 * end another.
 */
function nameBehind(label: string, real: readonly Input[]): string | undefined {
  return real
    .map((input) => input.label)
    .filter((name) => name !== "" && label.endsWith(` - ${name}`))
    .sort((a, b) => b.length - a.length)[0];
}

export type MicrophoneOption = { id: string; label: string };

/**
 * What a list offers: the computer's input by its name now, every microphone,
 * and a picked one that is not connected. Until the browser names the inputs
 * (`inputs` null, or without ids where it may not), a pick keeps its bare name:
 * whether it is connected is not known.
 */
export function microphoneOptions(
  inputs: readonly Input[] | null,
  choice: MicrophoneChoice | null,
  unnamed: (number: number) => string,
): MicrophoneOption[] {
  const listed = inputs ?? [];
  const named = inputs?.every(({ deviceId }) => deviceId !== "");
  const real = listed.filter(({ deviceId }) => !STAND_INS.has(deviceId));
  const usual = listed.find(({ deviceId }) => deviceId === DEFAULT_ID);
  const name = usual && nameBehind(usual.label, real);
  return [
    { id: COMPUTER_INPUT, label: name ? m.uiCallMicDefaultNamed({ name }) : m.uiCallMicDefault() },
    ...real.map(({ deviceId, label }, i) => ({ id: deviceId, label: label || unnamed(i + 1) })),
    ...(choice && !real.some(({ deviceId }) => deviceId === choice.id)
      ? [{ id: choice.id, label: named ? m.uiCallMicGone({ name: choice.label }) : choice.label }]
      : []),
  ];
}

/**
 * This computer's inputs, read again whenever one comes, goes or becomes the
 * computer's own; null until read. Nothing is read while no list is `shown`:
 * a person who never calls has their microphones left alone.
 */
export function useMicrophones(shown: boolean): readonly Input[] | null {
  const [inputs, setInputs] = useState<readonly Input[] | null>(null);
  useEffect(() => {
    // A window drawn without devices, as a test draws it, lists none.
    const { mediaDevices } = navigator;
    if (!shown || !mediaDevices) return;
    let live = true;
    const read = () =>
      void microphones().then(
        (next) => live && setInputs(next),
        () => {},
      );
    read();
    mediaDevices.addEventListener("devicechange", read);
    return () => {
      live = false;
      mediaDevices.removeEventListener("devicechange", read);
      setInputs(null);
    };
  }, [shown]);
  return inputs;
}
