import { join } from "node:path";
import { computerSizeStandIn, thisComputerSize } from "@core/browser/browserLimit";
import type { HostCapabilities } from "@core/host";
import { settingFrom } from "@shared/envSettings";
import { textDirection } from "@shared/i18n/languages";
import { chosenLanguage } from "@shared/i18n/start";
import { app, powerMonitor } from "electron";
import { startCallChip } from "./callChipWindow";
import { callShare } from "./callsShared";
import { followLock } from "./capture";
import { type CardOverlayHost, cardOverlayAbsence, startCardOverlay } from "./cardOverlayWindow";
import { readCardLibrary } from "./frames/cardLibraries";
import { windowFileViews } from "./frames/fileViews";
import { frameFontFiles } from "./frames/fontFiles";
import { frameLibPins } from "./frames/frameLibFiles";
import { FrameMountRegistry } from "./frames/frameMounts";
import { type FrameHosts, handleFrameProtocol } from "./frames/frameProtocol";
import { panelMountLimit } from "./frames/panelMountLimit";
import type { ElectronHostOptions } from "./host/electronHost";
import { broadcast, registerIpc } from "./ipc";
import type { KeyReminderStore } from "./keyReminders";
import { WorkLocalYes } from "./localYesWork";
import type { resetsFor } from "./reset/wiring";
import type { RendererSourceOptions } from "./security/rendererSource";
import type { Shell } from "./shell";
import { withFailuresLogged } from "./voice/voiceHelper";
import type { VoiceModelService } from "./voice/voiceModelService";
import { handleVoiceModelProtocol } from "./voice/voiceProtocol";
import type { WorkContext } from "./workContext";

/**
 * What an app with its first mate started wires up before its window opens:
 * the frames its pages draw in, the card overlay and the call's chip, the
 * local yes of work run for another first mate, IPC, and the machine's sleep,
 * wake and lock.
 */
export function wireWindowSurfaces(options: {
  mainDir: string;
  rendererSource: RendererSourceOptions;
  windowless: boolean;
  isDev: boolean;
  isRelease: boolean;
  systemLanguage: string;
  pageArguments: () => string[];
  dataDir: string;
  work: WorkContext;
  shell: Shell;
  host: HostCapabilities;
  secrets: ElectronHostOptions["secrets"];
  resets: ReturnType<typeof resetsFor>;
  frameLib: FrameHosts["lib"] & { pins: typeof frameLibPins };
  reminders: KeyReminderStore;
  voicePlace: Parameters<typeof registerIpc>[0]["voice"]["place"];
  voiceHelper: Parameters<typeof withFailuresLogged>[0];
  voiceLog: (line: string) => void;
  voiceModel: VoiceModelService;
}): { frameMounts: FrameMountRegistry; frameHosts: FrameHosts } {
  const { mainDir, rendererSource, windowless, isDev, isRelease, systemLanguage } = options;
  const { pageArguments, dataDir, work, shell, host, secrets, resets, frameLib } = options;
  const { reminders, voicePlace, voiceHelper, voiceLog, voiceModel } = options;
  // The host serves model files; download policy and the trail run through core dispatch.
  // A panel drawn in the frame realm reads the lib this build made
  // (out/frame-lib, beside out/main) and, for one of the captain's own or
  // one he added, the built files the first mate answers at exactly the
  // version asked for, whichever computer it is on - with the first mate's
  // panel library when those files were built for another version.
  const frameMounts = new FrameMountRegistry({
    // Sized from this computer's memory as its task browsers are; the
    // dev and end-to-end stand-in INFINITARY_COMPUTER_SIZE answers here.
    panelCap: panelMountLimit(
      computerSizeStandIn(process.env, app.isPackaged) ?? thisComputerSize(),
    ),
    panels: {
      libPins: frameLibPins,
      version: app.getVersion(),
      panelFiles: (request) => shell.panelFiles(request),
      panelLibrary: (version) => shell.panelLibrary(version),
    },
    library: (name) => readCardLibrary(shell.pictures(), name),
  });
  const fileViews = windowFileViews(shell, frameLib.pins);
  // The card overlay (docs/card-overlay.md): a Mac's and a Windows PC's, and never a run's, which has no window.
  const overlayMarks = settingFrom(process.env, "OVERLAY_MARKS");
  const cardOverlay: CardOverlayHost = startCardOverlay({
    mainDir,
    rendererSource,
    keymap: shell.keymap,
    pageArguments,
    preferences: shell.preferences,
    rightToLeft: () =>
      textDirection(chosenLanguage(shell.preferences.get().appearance.language, systemLanguage)) ===
      "rtl",
    file: join(app.getPath("userData"), "card-overlay.json"),
    absent: cardOverlayAbsence(windowless),
    isDev,
    devTools: !isRelease,
    ...(overlayMarks ? { mark: (line: string) => console.info(`[card overlay] ${line}`) } : {}),
  });
  cardOverlay.controller.subscribe((value) => broadcast("inf:overlay:settings", value));
  // The call's chip over other apps (docs/live-voice/chip-over-other-apps.md).
  const callChip = startCallChip({
    mainDir,
    rendererSource,
    pageArguments,
    isDev,
    devTools: !isRelease,
    overlayOn: () => cardOverlay.controller.current().on,
    hush: (on) => callShare.ask(null, { kind: "hush", on }),
  });
  cardOverlay.controller.subscribe(() => callChip.update());
  // The call's mute key and its chip are held only while a call is on in a page of this program.
  callShare.onChange((on) => {
    cardOverlay.controller.calling(on);
    callChip.calling(on);
  });
  // The yes of the work this computer runs for another first mate, read and answered here.
  const workLocalYes = new WorkLocalYes({
    workDir: work.place.dataDir,
    broadcast: (state) => broadcast("inf:local-yes:work", state),
  });
  workLocalYes.start();
  registerIpc({
    workLocalYes,
    rendererSource,
    dataDir,
    shell,
    keyReminders: reminders,
    cardOverlay,
    host,
    frameMounts,
    fileViews,
    voice: {
      place: voicePlace,
      helper: withFailuresLogged(voiceHelper, voiceLog),
      log: voiceLog,
    },
    reset: resets.inApp(shell, secrets?.authentication),
  });
  handleVoiceModelProtocol(voiceModel);
  const frameHosts: FrameHosts = {
    mounts: frameMounts,
    fonts: frameFontFiles,
    pictures: () => shell.pictures(),
    lib: frameLib,
    views: fileViews,
  };
  handleFrameProtocol(frameHosts);
  // A 5-minute setInterval fires once late after a sleep and then drifts,
  // which is exactly when a reading is most likely to be both wrong and
  // fixable. The shell owns this trigger because only the shell can see the
  // machine wake; the core just gets told. (Coming back online is the
  // renderer's own `online` event, which already has a refresh channel.)
  powerMonitor.on("resume", () => shell.resumed());
  powerMonitor.on("suspend", () => shell.suspended());
  followLock();
  return { frameMounts, frameHosts };
}
