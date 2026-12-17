import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import { type WaitingCounts, waitingCountsOf } from "@core/waitingCounts";
import { onLanguageChange } from "@shared/i18n/current";
import { DEFAULT_WAITING_INDICATOR } from "@shared/preferences";
import { app, BrowserWindow, screen } from "electron";
import {
  type Camera,
  DETAIL_HEIGHT,
  type OverlayPlacement,
  overlayPlacements,
  type Rect,
  wingWidth,
} from "./notchOverlayGeometry";
import { notchOverlayPage } from "./notchOverlayPage";
import { notchReadout } from "./notchReadout";
import { WaitingCards } from "./waitingCards";
import type { PreferenceSource } from "./windowSize";
import { markNotchWindow } from "./windows";

// Electron's work area moves with the menu bar in full screen. AppKit's camera guides
// don't. Read just those public dimensions, without sending Apple events to any app.
const guides = `ObjC.import('AppKit');
const displays = $.NSScreen.screens;
function camera(id) {
  for (let i = 0; i < displays.count; i++) {
    const s = displays.objectAtIndex(i);
    if (ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber')) !== Number(id)) continue;
    return [s.auxiliaryTopLeftArea.size.width, s.auxiliaryTopRightArea.size.width, s.safeAreaInsets.top];
  }
}
function run(argv) { return JSON.stringify(camera(argv[0])); }`;

async function cameraOn(id: number): Promise<Camera | undefined> {
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", guides, String(id)],
      { env: hostEnv(), timeout: 3000 },
    );
    const [left, right, top] = JSON.parse(stdout);
    if ([left, right, top].every(Number.isFinite))
      return { left: Math.floor(left), right: Math.floor(right), top: Math.ceil(top) };
  } catch {
    // A Mac that blocks the interpreter can still use the menu bar's dimensions.
  }
  return undefined;
}

function createPanel(
  placement: OverlayPlacement,
  cameraGap: number,
  open: () => void,
  closed: () => void,
) {
  const { layout, row } = placement;
  const win = new BrowserWindow({
    ...row,
    height: row.height + DETAIL_HEIGHT,
    type: "panel",
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    focusable: false,
    // macOS otherwise keeps a window below the menu bar, where the notch is not.
    enableLargerThanScreen: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  markNotchWindow(win);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  win.setHiddenInMissionControl(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  let ready = false;
  let counts = waitingCountsOf([]);
  let preview = false;
  let paint = 0;
  let clock: ReturnType<typeof setInterval> | undefined;

  function draw(): void {
    if (!ready || win.isDestroyed()) return;
    const visible = preview || counts.decisions + counts.notes + counts.attention > 0;
    const revision = ++paint;
    if (visible && !win.isVisible()) win.showInactive();
    const data = JSON.stringify(notchReadout(counts, Date.now(), preview));
    void win.webContents.executeJavaScript(`window.setCounts(${data})`).then(
      () => {
        // A fresh card can arrive during retraction. An older paint must never hide it.
        if (!visible && !win.isDestroyed() && revision === paint) win.hide();
      },
      () => {
        if (!win.isDestroyed()) win.destroy();
      },
    );
  }

  win.webContents.on("page-title-updated", (_event, title) => {
    if (win.isDestroyed()) return;
    if (title.startsWith("open:")) open();
    if (title.startsWith("enter:")) {
      win.setIgnoreMouseEvents(false);
      // Each display refreshes its own age only while someone reads it.
      clearInterval(clock);
      clock = setInterval(draw, 15_000);
      draw();
    }
    if (title.startsWith("leave:")) {
      clearInterval(clock);
      win.setIgnoreMouseEvents(true, { forward: true });
    }
  });
  win.once("closed", () => {
    clearInterval(clock);
    closed();
  });
  void win
    .loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(notchOverlayPage(layout, cameraGap))}`,
    )
    .then(
      () => {
        ready = true;
        draw();
      },
      () => {
        if (!win.isDestroyed()) win.destroy();
      },
    );
  return {
    layout,
    cameraGap,
    move(next: Rect) {
      if (!win.isDestroyed()) win.setBounds({ ...next, height: next.height + DETAIL_HEIGHT });
    },
    show(next: WaitingCounts, showZeros: boolean) {
      counts = next;
      preview = showZeros;
      draw();
    },
    destroy() {
      if (!win.isDestroyed()) win.destroy();
    },
  };
}

/** All screens read the same stack, but hover and visibility belong to each screen's panel. */
export function startNotchOverlay(
  open: () => void,
  preferences: Pick<PreferenceSource, "get" | "subscribe">,
): WaitingCards {
  let choice = preferences.get().appearance.waitingIndicator ?? DEFAULT_WAITING_INDICATOR;
  let camera: Camera | undefined;
  const empty = waitingCountsOf([]);
  let counts = empty;
  const panels = new Map<number, ReturnType<typeof createPanel>>();
  let placements: Map<number, OverlayPlacement> | undefined;
  let revision = 0;
  let preview = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function finishPreview(): void {
    clearTimeout(expiry);
    preview = false;
    draw();
  }

  function activate(): void {
    open();
    if (preview) finishPreview();
  }

  function gap({ layout, row }: OverlayPlacement): number {
    return layout === "notch" ? row.width - 2 * wingWidth(choice.width) : 0;
  }

  function draw(): void {
    if (!placements) return;
    const current = !preview && BrowserWindow.getFocusedWindow() ? empty : counts;
    for (const [id, placement] of placements) {
      let panel = panels.get(id);
      if (!panel && (preview || current.decisions + current.notes + current.attention)) {
        panel = createPanel(placement, gap(placement), activate, () => {
          if (panels.get(id) !== panel) return;
          placements?.delete(id);
          panels.delete(id);
        });
        panels.set(id, panel);
      }
      panel?.show(current, preview);
    }
  }

  function arrange(): void {
    // A slow camera read must not use up the preview before a panel can appear.
    clearTimeout(expiry);
    if (preview) expiry = setTimeout(finishPreview, 3000);
    placements = overlayPlacements(
      choice.enabled ? screen.getAllDisplays() : [],
      camera,
      choice.width,
    );
    for (const [id, panel] of panels) {
      const next = placements.get(id);
      if (next?.layout === panel.layout && panel.cameraGap === gap(next)) panel.move(next.row);
      else {
        panels.delete(id);
        panel.destroy();
      }
    }
    draw();
  }

  async function place(): Promise<void> {
    const reading = ++revision;
    const builtIn = choice.enabled && screen.getAllDisplays().find((display) => display.internal);
    const guides = builtIn ? await cameraOn(builtIn.id) : undefined;
    if (reading !== revision) return;
    camera = guides;
    arrange();
  }

  preferences.subscribe(({ appearance }) => {
    const was = choice;
    choice = appearance.waitingIndicator ?? DEFAULT_WAITING_INDICATOR;
    if (was.enabled === choice.enabled && (!choice.enabled || was.width === choice.width)) return;
    preview = choice.enabled;
    if (was.enabled !== choice.enabled) {
      placements = undefined;
      void place();
    } else if (placements) {
      // Reuse the camera guides, or let the outstanding read place the latest width.
      arrange();
    }
  });
  app.on("browser-window-focus", draw);
  app.on("browser-window-blur", draw);
  onLanguageChange(draw);
  screen.on("display-added", place);
  screen.on("display-removed", place);
  screen.on("display-metrics-changed", (_event, _display, changed) => {
    if (changed.some((metric) => metric !== "workArea")) void place();
  });
  void place();
  return new WaitingCards((next) => {
    counts = next;
    draw();
  });
}
