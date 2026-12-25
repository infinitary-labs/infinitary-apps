import type { CaptureKinds, CaptureStarted } from "@shared/capture";
import { settingFrom } from "@shared/envSettings";
import type { MicAccess } from "@shared/voice";
import { app, powerMonitor, systemPreferences, type WebContents } from "electron";
import { hostPlatform } from "../core/platform";
import { micAccess } from "./voice/micAccess";

/**
 * The one card capture this computer runs (docs/live-prototype-security.md,
 * "Camera and microphone"). The windows' pages open the devices; the main
 * process lets them (`allows`, read by ./security/permissions.ts) only while
 * a capture it named runs, and ends it when the computer locks or sleeps, its
 * window goes or loads again, or another window starts one.
 */

/** A window that captures, as this owner needs it. */
export type Captor = {
  /** Tells the window its capture ended. */
  ended: (id: number) => void;
  /** Hears the window go or load again; answers the way to stop hearing. */
  onGone: (listener: () => void) => () => void;
};

export type CapturesDeps = {
  /** Whether a card may be offered this computer's camera at all. */
  camera: () => boolean;
  /** What the system answers for a device, read without asking a person. */
  access: (kind: keyof CaptureKinds) => MicAccess;
  /** Whether the computer is locked now, where the system can be asked. */
  locked: () => boolean;
};

/** How often a running capture asks whether the computer is locked, where no event says so. */
export const LOCK_ASKED_MS = 1_000;

export class Captures {
  private running: {
    id: number;
    window: object;
    kinds: CaptureKinds;
    tell: () => void;
    stopHearing: () => void;
    lockAsked: ReturnType<typeof setInterval>;
  } | null = null;
  private lastId = 0;
  /** The screen is locked, or the computer sleeps, as its events said last: a computer wakes still locked. */
  private readonly away = { locked: false, asleep: false };

  constructor(private readonly deps: CapturesDeps) {}

  offersCamera(): boolean {
    return this.deps.camera();
  }

  /** Whether the app's own page may open a camera or microphone for a card now. */
  allows(kind: keyof CaptureKinds): boolean {
    return this.running?.kinds[kind] === true;
  }

  begin(key: object, captor: Captor, kinds: CaptureKinds): CaptureStarted {
    if (this.away.locked || this.away.asleep || this.deps.locked())
      return { ok: false, why: "locked" };
    if (kinds.camera && !this.deps.camera()) return { ok: false, why: "off" };
    for (const kind of ["camera", "microphone"] as const) {
      if (!kinds[kind]) continue;
      const access = this.deps.access(kind);
      if (access === "denied") return { ok: false, why: "off" };
      if (access === "restricted") return { ok: false, why: "managed" };
    }
    // The same window asking again widens its own capture, which it goes on holding.
    this.stop(this.running?.window !== key);
    this.lastId += 1;
    const id = this.lastId;
    const lockAsked = setInterval(() => {
      if (this.deps.locked()) this.stop(true);
    }, LOCK_ASKED_MS);
    this.running = {
      id,
      window: key,
      kinds,
      tell: () => captor.ended(id),
      stopHearing: captor.onGone(() => {
        if (this.running?.id === id) this.stop(false);
      }),
      lockAsked,
    };
    return { ok: true, id };
  }

  /** The window ended its own capture. */
  end(key: object, id: number): void {
    if (this.running?.id === id && this.running.window === key) this.stop(false);
  }

  /** The screen locked or the computer went to sleep, or it is back. */
  setAway(why: "locked" | "asleep", away: boolean): void {
    this.away[why] = away;
    if (away) this.stop(true);
  }

  private stop(tell: boolean): void {
    const { running } = this;
    if (!running) return;
    this.running = null;
    clearInterval(running.lockAsked);
    running.stopHearing();
    if (tell) running.tell();
  }
}

/**
 * Whether this computer offers a card its camera. A Mac asks a person for the
 * camera in the app's name, which the app does not ask yet, so there a card is
 * offered the microphone alone. An unpackaged run on Chromium's stand-in
 * devices offers its stand-in camera with INFINITARY_CAPTURE_CAMERA=stand-in.
 */
function cameraOffered(): boolean {
  if (hostPlatform() !== "darwin") return true;
  return (
    !app.isPackaged &&
    app.commandLine.hasSwitch("use-fake-device-for-media-stream") &&
    settingFrom(process.env, "CAPTURE_CAMERA")?.trim() === "stand-in"
  );
}

function cameraAccess(): MicAccess {
  return hostPlatform() === "win32" ? systemPreferences.getMediaAccessStatus("camera") : "unknown";
}

export const captures = new Captures({
  camera: cameraOffered,
  access: (kind) => (kind === "camera" ? cameraAccess() : micAccess()),
  locked: () => powerMonitor.getSystemIdleState(1) === "locked",
});

/** Ends a capture as the screen locks or the computer sleeps. A Linux desktop sends no lock event, so there it is asked. */
export function followLock(): void {
  powerMonitor.on("lock-screen", () => captures.setAway("locked", true));
  powerMonitor.on("unlock-screen", () => captures.setAway("locked", false));
  powerMonitor.on("suspend", () => captures.setAway("asleep", true));
  powerMonitor.on("resume", () => captures.setAway("asleep", false));
}

export function captorOf(window: WebContents): Captor {
  return {
    ended: (id) => {
      if (!window.isDestroyed()) window.send("inf:capture:ended", { id });
    },
    onGone: (listener) => {
      const navigated = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (event.isMainFrame && !event.isSameDocument) listener();
      };
      window.once("destroyed", listener);
      window.on("did-start-navigation", navigated);
      window.once("render-process-gone", listener);
      return () => {
        window.off("destroyed", listener);
        window.off("did-start-navigation", navigated);
        window.off("render-process-gone", listener);
      };
    },
  };
}
