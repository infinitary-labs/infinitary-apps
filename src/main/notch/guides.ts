import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hostEnv } from "@core/hostEnv";
import type { Camera } from "./placement";

// Electron's work area moves with the menu bar in full screen. AppKit's camera guides
// don't. Read just those public dimensions, without sending Apple events to any app.
const SCRIPT = `ObjC.import('AppKit');
const displays = $.NSScreen.screens;
function camera(id) {
  for (let i = 0; i < displays.count; i++) {
    const s = displays.objectAtIndex(i);
    if (ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber')) !== Number(id)) continue;
    return [s.auxiliaryTopLeftArea.size.width, s.auxiliaryTopRightArea.size.width, s.safeAreaInsets.top];
  }
}
function run(argv) { return JSON.stringify(camera(argv[0])); }`;

/**
 * The camera guides of one Mac display: the menu bar's free width on each side
 * of the camera housing and the top inset. Undefined on a display without a
 * camera, and where the interpreter is blocked, which then gets an island.
 */
export async function cameraOn(displayId: number): Promise<Camera | undefined> {
  try {
    const { stdout } = await promisify(execFile)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", SCRIPT, String(displayId)],
      { env: hostEnv(), timeout: 3000 },
    );
    const [left, right, top] = JSON.parse(stdout);
    if ([left, right, top].every(Number.isFinite) && top > 0)
      return { left: Math.floor(left), right: Math.floor(right), top: Math.ceil(top) };
  } catch {
    // A Mac that blocks the interpreter still gets the menu bar's island.
  }
  return undefined;
}
