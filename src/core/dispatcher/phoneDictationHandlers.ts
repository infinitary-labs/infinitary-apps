import { type InvokeResponse, parseInvokeRequest } from "@shared/ipc";
import type { BrowserViewer } from "../browser/browserViews";
import { PhoneDictation } from "../call/phoneDictation";
import type { CoreEventSink } from "../events";
import type { HostCapabilities } from "../host";
import type { ComputerDictation } from "../storage/computerDictation";
import { dictationHandlers, downloadVoiceModel, voiceModelReady } from "./dictationHandlers";

const CHANNELS = [
  "inf:phone-dictation:get",
  "inf:phone-dictation:start",
  "inf:phone-dictation:piece",
  "inf:phone-dictation:end",
] as const;
type PhoneDictationChannel = (typeof CHANNELS)[number];

export function isPhoneDictationChannel(channel: string): channel is PhoneDictationChannel {
  return (CHANNELS as readonly string[]).includes(channel);
}

// i18n-exempt: the refusal of a window or the crew, which have no such control, never shown
const PHONE_ONLY = "Only a paired phone asks this computer to write what it heard.";

/** This computer's own dictation, and the words it writes for a paired phone on the same switch, model and helper. */
export function homeDictation(
  host: Pick<HostCapabilities, "voice" | "app">,
  local: ComputerDictation,
  emit: CoreEventSink,
) {
  // Every download here goes through this, so a phone hears one a window started too.
  const voice = host.voice && {
    ...host.voice,
    ensureModel: async (progress: Parameters<typeof host.voice.ensureModel>[0]) => {
      try {
        await host.voice?.ensureModel((value) => {
          phone.download(value.fraction);
          progress(value);
        });
      } finally {
        phone.download(undefined);
      }
    },
  };
  const helper = host.voice?.helper;
  const noHelper = async (): Promise<never> => {
    throw new Error("This host has no speech helper.");
  };
  const phone = new PhoneDictation({
    enabled: () => local.choice.enabled,
    place: helper?.place ?? (async () => "none"),
    modelReady: () => voiceModelReady(voice, host.app),
    ensureModel: () =>
      downloadVoiceModel(voice, emit).catch((error: unknown) => {
        // The phone hears only that it failed, and a run has no window to say why.
        // i18n-exempt: a log line, never shown to a person
        console.warn(`[voice] Download requested by a phone failed: ${String(error)}`);
        throw error;
      }),
    warmUp: helper?.warmUp ?? noHelper,
    transcribe: helper?.transcribe ?? noHelper,
    tell: (view) => emit("inf:phone-dictation", view),
  });
  const refuse = () => {
    throw new Error(PHONE_ONLY);
  };
  return {
    handlers: {
      ...dictationHandlers(local, voice, host.app, (channel, payload) => {
        emit(channel, payload);
        if (channel === "inf:settings:dictation") phone.switched();
      }),
      "inf:phone-dictation:get": refuse,
      "inf:phone-dictation:start": refuse,
      "inf:phone-dictation:piece": refuse,
      "inf:phone-dictation:end": refuse,
    },
    /** `viewer` is the phone its connection proved; one that may only read was refused there (`answerRequest`). */
    answer: async (
      channel: PhoneDictationChannel,
      rawArgs: unknown,
      viewer: BrowserViewer | undefined,
    ): Promise<InvokeResponse<PhoneDictationChannel>> => {
      if (!viewer?.phone || !viewer.device) return refuse();
      if (channel === "inf:phone-dictation:get") {
        parseInvokeRequest(channel, rawArgs);
        return phone.view();
      }
      if (channel === "inf:phone-dictation:start") {
        parseInvokeRequest(channel, rawArgs);
        return phone.start();
      }
      if (channel === "inf:phone-dictation:piece")
        return phone.piece(viewer.device, ...parseInvokeRequest(channel, rawArgs));
      phone.end(viewer.device, ...parseInvokeRequest(channel, rawArgs));
      return { ok: true };
    },
  };
}
