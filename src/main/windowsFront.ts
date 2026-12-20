import koffi from "koffi";

/**
 * Windows' own calls for the card overlay (docs/card-overlay.md, "On
 * Windows"): the window in front at the key, given the front back as the
 * panel goes, and whether a program holds exclusive full screen. The calls
 * go through koffi, which already loads user32 on Windows
 * (./windowsDisplay.ts); where they do not load, nothing is noted, nothing
 * handed back, and no program counts as exclusive.
 */

/** The user32 and shell32 calls, as koffi gives them: a pointer argument is a one-item array it fills. */
export type FrontApi = {
  foreground: () => number;
  ownerOf: (window: number, pid: number[]) => number;
  setForeground: (window: number) => number;
  notificationState: (state: number[]) => number;
};

let api: FrontApi | null | undefined;

function frontApi(): FrontApi | null {
  if (api !== undefined) return api;
  try {
    const user32 = koffi.load("user32.dll");
    const shell32 = koffi.load("shell32.dll");
    api = {
      // i18n-exempt: a Windows function's signature
      foreground: user32.func("uintptr_t __stdcall GetForegroundWindow()"),
      ownerOf: user32.func(
        // i18n-exempt: a Windows function's signature
        "uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32_t *lpdwProcessId)",
      ),
      // i18n-exempt: a Windows function's signature
      setForeground: user32.func("int __stdcall SetForegroundWindow(uintptr_t hWnd)"),
      notificationState: shell32.func(
        // i18n-exempt: a Windows function's signature
        "int32_t __stdcall SHQueryUserNotificationState(_Out_ int32_t *pquns)",
      ),
    };
  } catch {
    api = null;
  }
  return api;
}

/** A window by its handle and the process that owns it, so a handle Windows reused names no other window. */
export type FrontWindow = { window: number; pid: number };

function ownerOf(calls: Pick<FrontApi, "ownerOf">, window: number): number {
  const pid = [0];
  return calls.ownerOf(window, pid) === 0 ? 0 : (pid[0] ?? 0);
}

/** The window in front now, or null when there is none or the calls did not load. */
export function frontWindow(): FrontWindow | null {
  const calls = frontApi();
  if (!calls) return null;
  try {
    const window = Number(calls.foreground());
    if (!window) return null;
    const pid = ownerOf(calls, window);
    return pid ? { window, pid } : null;
  } catch {
    return null;
  }
}

/**
 * Puts `noted` in front again, only while that very window still exists
 * under the same process: a game that quit meanwhile stays gone, and a
 * handle Windows gave another window is left alone. It works only while
 * this app holds the front, which the panel does until it goes.
 */
export function giveFrontBack(
  noted: FrontWindow | null,
  calls: Pick<FrontApi, "ownerOf" | "setForeground"> | null = frontApi(),
): void {
  if (!calls || !noted) return;
  try {
    // A closed window has no owner, which Windows reads as process 0.
    if (ownerOf(calls, noted.window) !== noted.pid) return;
    calls.setForeground(noted.window);
  } catch {}
}

/** `QUNS_RUNNING_D3D_FULL_SCREEN`: a Direct3D program holds exclusive full screen. */
const RUNNING_D3D_FULL_SCREEN = 3;

/**
 * Whether a program holds exclusive full screen now, as Windows tells its
 * notifications (`SHQueryUserNotificationState`). A borderless game
 * does not read as this.
 */
export function exclusiveFullScreen(): boolean {
  const calls = frontApi();
  if (!calls) return false;
  try {
    const state = [0];
    return calls.notificationState(state) === 0 && state[0] === RUNNING_D3D_FULL_SCREEN;
  } catch {
    return false;
  }
}

const GWL_STYLE = -16;
/** `WS_CAPTION`: a window with a title bar. A full-screen program has none; a maximized window does. */
const WS_CAPTION = 0xc00000;
/** Windows' own desktop windows, which fill a display but hold nothing of a program. */
// i18n-exempt: Windows' own window class names
const DESKTOP_CLASSES = new Set(["Progman", "WorkerW"]);

type CoverApi = {
  foreground: () => number;
  rectOf: (
    window: number,
    rect: { left: number; top: number; right: number; bottom: number },
  ) => number;
  styleOf: (window: number, index: number) => number;
  classOf: (window: number, name: Uint16Array, size: number) => number;
};

let cover: CoverApi | null | undefined;

function coverApi(): CoverApi | null {
  if (cover !== undefined) return cover;
  try {
    // i18n-exempt: a Windows library name
    const user32 = koffi.load("user32.dll");
    // i18n-exempt: a Windows structure's name
    koffi.struct("GlanceWindowRect", {
      left: "int32_t",
      top: "int32_t",
      right: "int32_t",
      bottom: "int32_t",
    });
    cover = {
      // i18n-exempt: a Windows function's signature
      foreground: user32.func("uintptr_t __stdcall GetForegroundWindow()"),
      // i18n-exempt: a Windows function's signature
      rectOf: user32.func(
        // i18n-exempt: a Windows function's signature
        "int __stdcall GetWindowRect(uintptr_t hWnd, _Out_ GlanceWindowRect *rect)",
      ),
      // i18n-exempt: a Windows function's signature
      styleOf: user32.func("int32_t __stdcall GetWindowLongW(uintptr_t hWnd, int nIndex)"),
      classOf: user32.func(
        // i18n-exempt: a Windows function's signature
        "int __stdcall GetClassNameW(uintptr_t hWnd, _Out_ uint16_t *name, int size)",
      ),
    };
  } catch {
    cover = null;
  }
  return cover;
}

export type ScreenRect = { left: number; top: number; right: number; bottom: number };

/**
 * The window in front, when it is a full-screen program's: one with no title
 * bar and not Windows' own desktop. Its rectangle in screen pixels, for each
 * display to compare with its own (`coversDisplay`); null when the front
 * window is an ordinary one or the calls did not load. A borderless game and
 * an exclusive one both read this way, and only the display they fill counts.
 */
export function fullScreenWindow(): ScreenRect | null {
  const calls = coverApi();
  if (!calls) return null;
  try {
    const window = Number(calls.foreground());
    if (!window) return null;
    if ((calls.styleOf(window, GWL_STYLE) & WS_CAPTION) === WS_CAPTION) return null;
    const name = new Uint16Array(64);
    const length = calls.classOf(window, name, name.length);
    if (DESKTOP_CLASSES.has(String.fromCharCode(...name.subarray(0, length)))) return null;
    const rect = { left: 0, top: 0, right: 0, bottom: 0 };
    return calls.rectOf(window, rect) ? rect : null;
  } catch {
    return null;
  }
}
