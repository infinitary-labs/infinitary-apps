import { settingFrom } from "@shared/envSettings";
import {
  type CoreInvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  parseInvokeRequest,
} from "@shared/ipc";
import type { VoiceDownloadProgress } from "@shared/voice";
import { WINDOW_DICTATION_CHANNELS } from "@shared/windowAsks";
import type { CoreEventSink } from "../events";
import type { HostAppInfo, HostCapabilities } from "../host";
import type { ComputerDictation } from "../storage/computerDictation";
import type { CoreHandlers } from "./catalogDispatch";

const channels = [
  ...WINDOW_DICTATION_CHANNELS,
  "inf:voice:primed",
] as const satisfies readonly CoreInvokeChannel[];

type LocalChannel = (typeof channels)[number];
type LocalHandlers = Pick<CoreHandlers, LocalChannel>;

export function isDictationChannel(channel: CoreInvokeChannel): channel is LocalChannel {
  return channels.some((local) => local === channel);
}

type Voice = HostCapabilities["voice"];

export async function voiceModelReady(
  voice: Voice,
  app: Pick<HostAppInfo, "packaged">,
): Promise<boolean> {
  return (
    (!app.packaged && settingFrom(process.env, "VOICE_MODEL_READY") === "1") ||
    (await voice?.modelReady()) === true
  );
}

/** Downloads the missing speech model, with its progress on every window. */
export async function downloadVoiceModel(voice: Voice, emit: CoreEventSink): Promise<void> {
  if (!voice) throw new Error("Voice download is unavailable on this host.");
  // The last byte can arrive before the final rename. A window that did not
  // start this download learns it can dictate from the completion push.
  let complete: VoiceDownloadProgress | undefined;
  await voice.ensureModel((progress) => {
    if (progress.fraction === 1) complete = progress;
    else emit("inf:voice:progress", progress);
  });
  if (complete) emit("inf:voice:progress", complete);
}

/** The same local operations with or without a first mate running on this computer. */
export function dictationHandlers(
  local: ComputerDictation,
  voice: Voice,
  app: Pick<HostAppInfo, "packaged">,
  emit: CoreEventSink,
): LocalHandlers {
  return {
    "inf:voice:status": async () => ({
      modelReady: await voiceModelReady(voice, app),
      firstUse: !(await local.read()).primed,
    }),
    "inf:voice:ensure-model": async () => {
      await downloadVoiceModel(voice, emit);
      return { ok: true as const };
    },
    "inf:voice:primed": async () => {
      await local.prime();
      return { ok: true as const };
    },
    "inf:settings:dictation:get": async () => (await local.read()).choice,
    "inf:settings:dictation:set": async (setting) => {
      await local.set(setting);
      emit("inf:settings:dictation", setting);
      return setting;
    },
  };
}

/** A view has no local core dispatcher to check the renderer's request. */
export async function dispatchDictation<C extends LocalChannel>(
  handlers: LocalHandlers,
  channel: C,
  rawArgs: unknown[],
): Promise<InvokeResponse<C>> {
  const handler = handlers[channel] as (
    ...args: InvokeRequest<C>
  ) => InvokeResponse<C> | Promise<InvokeResponse<C>>;
  return handler(...parseInvokeRequest(channel, rawArgs));
}
