import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { DevicePick } from "../design/voice/CallControls";
import {
  COMPUTER_INPUT,
  microphoneOptions,
  pickMicrophone,
  useMicrophoneChoice,
  useMicrophones,
} from "./callMicrophone";

/** The microphone for calls as a list draws it, in the call's row and in Settings, while it is `shown`. */
export function useMicrophonePick(label: string, shown: boolean): DevicePick {
  const inputs = useMicrophones(shown);
  const choice = useMicrophoneChoice((s) => s.choice);
  const choices = microphoneOptions(inputs, choice, (number) =>
    m.captureUnnamedDevice({ number: formatNumber(number) }),
  );
  return {
    label,
    choices,
    picked: choice?.id ?? COMPUTER_INPUT,
    onPick: (id) =>
      pickMicrophone(id === COMPUTER_INPUT ? null : (choices.find((one) => one.id === id) ?? null)),
  };
}
