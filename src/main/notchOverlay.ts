import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import { waitingCountsOf } from "@core/waitingCounts";
import { onLanguageChange } from "@shared/i18n/current";
import { app, BrowserWindow, screen } from "electron";
import { type Camera, DETAIL_HEIGHT, notchOverlayBounds, type Rect } from "./notchOverlayGeometry";
import { notchOverlayPage } from "./notchOverlayPage";
import { notchReadout } from "./notchReadout";
import { showWaitingItem } from "./trayIcon";
import { WaitingCards } from "./waitingCards";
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

/** One indicator for the desktop's lifetime. The tray and wings are mutually exclusive. */
export function startNotchOverlay(open: () => void): WaitingCards {
  const empty = waitingCountsOf([]);
  let counts = empty;
  let bounds: Rect | null | undefined;
  let panel: BrowserWindow | undefined;
  let ready = false;
  let placement = 0;
  let paint = 0;
  let clock: ReturnType<typeof setInterval> | undefined;

  function stopClock(): void {
    clearInterval(clock);
    clock = undefined;
  }

  function create(row: Rect): BrowserWindow {
    const win = new BrowserWindow({
      ...row,
      height: row.height + DETAIL_HEIGHT,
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
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.on("page-title-updated", (_event, title) => {
      if (panel !== win) return;
      if (title.startsWith("open:")) open();
      if (title.startsWith("enter:")) {
        win.setIgnoreMouseEvents(false);
        // Refresh on entry and while reading, not when the detail is folded away.
        stopClock();
        clock = setInterval(draw, 15_000);
        draw();
      }
      if (title.startsWith("leave:")) {
        stopClock();
        win.setIgnoreMouseEvents(true, { forward: true });
      }
    });
    win.once("closed", () => {
      if (panel !== win) return;
      stopClock();
      ready = false;
      panel = undefined;
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(notchOverlayPage())}`).then(
      () => {
        if (panel !== win) return;
        ready = true;
        draw();
      },
      () => fallback(win),
    );
    return win;
  }

  function fallback(win: BrowserWindow): void {
    if (panel !== win) return;
    bounds = null;
    win.destroy();
    draw();
  }

  function draw(): void {
    if (bounds === undefined) return;
    const current = BrowserWindow.getFocusedWindow() ? empty : counts;
    showWaitingItem(bounds ? empty : current, open);
    if (!bounds) return;
    const visible = current.decisions + current.notes + current.attention > 0;
    if (!panel && visible) panel = create(bounds);
    const win = panel;
    if (!win || !ready) return;
    const revision = ++paint;
    if (visible && !win.isVisible()) win.showInactive();
    const data = JSON.stringify(notchReadout(current));
    void win.webContents.executeJavaScript(`window.setCounts(${data})`).then(
      () => {
        // A fresh card can arrive during retraction. An older paint must never hide it.
        if (!visible && panel === win && revision === paint) win.hide();
      },
      () => fallback(win),
    );
  }

  async function place(): Promise<void> {
    const reading = ++placement;
    const display = screen.getAllDisplays().find((d) => d.internal);
    const camera = display ? await cameraOn(display.id) : undefined;
    if (placement !== reading) return;
    bounds = display ? notchOverlayBounds(display, camera) : null;
    if (!bounds) panel?.destroy();
    else panel?.setBounds({ ...bounds, height: bounds.height + DETAIL_HEIGHT });
    draw();
  }

  app.on("browser-window-focus", draw);
  app.on("browser-window-blur", draw);
  onLanguageChange(draw);
  screen.on("display-added", place);
  screen.on("display-removed", place);
  screen.on("display-metrics-changed", (_event, display, changed) => {
    if (display.internal && changed.some((metric) => metric !== "workArea")) void place();
  });
  void place();
  return new WaitingCards((next) => {
    counts = next;
    draw();
  });
}
