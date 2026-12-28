import koffi from "koffi";
import { hostPlatform } from "../core/platform";

/**
 * Whether a Mac display has no menu bar because another app is full screen
 * (docs/glance.md, "Hidden"). Electron's work area does not say: on a notched
 * display macOS keeps the strip beside the camera housing reserved in full
 * screen, so the work area never loses it. While the menu bar is hidden the
 * system lays a window of its menu bar agent over the strip, which is absent
 * with the menu bar showing, with a maximized window and with a hidden Dock
 * (measured on a notched MacBook). The window list gives owner, layer and
 * bounds without any permission; no title is read.
 */

/** The layer the menu bar agent's window sits at while the menu bar is hidden. */
export const SHIELD_LAYER = 25;
/** The system process that owns that window. */
export const SHIELD_OWNER = "MenuBarAgent";

/** One entry of the window list, in screen points with the origin at the top left. */
export type ListedWindow = {
  layer: number;
  owner: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** How far, in points, a window's edge may sit from the strip's and still be the strip. */
const EDGE = 1;

/** The measured strip of a display: its top-left corner, its width and the menu bar's height Electron reports. */
export type Strip = { x: number; y: number; width: number; height: number };

/** Whether `windows` holds the menu bar agent's window on exactly `strip`: its top, width and height, not any full-width window. */
export function shieldOver(windows: readonly ListedWindow[], strip: Strip): boolean {
  return windows.some(
    (win) =>
      win.layer === SHIELD_LAYER &&
      win.owner === SHIELD_OWNER &&
      Math.abs(win.x - strip.x) <= EDGE &&
      Math.abs(win.y - strip.y) <= EDGE &&
      Math.abs(win.width - strip.width) <= EDGE &&
      Math.abs(win.height - strip.height) <= EDGE,
  );
}

type Calls = {
  copyWindows: (options: number, relativeTo: number) => unknown;
  count: (list: unknown) => number;
  at: (list: unknown, index: number) => unknown;
  get: (dict: unknown, key: unknown) => unknown;
  makeString: (allocator: null, text: string, encoding: number) => unknown;
  number: (value: unknown, type: number, out: number[]) => boolean;
  string: (value: unknown, out: Buffer, size: number, encoding: number) => boolean;
  rect: (dict: unknown, out: Record<string, number>) => boolean;
  release: (value: unknown) => void;
};

let calls: Calls | null | undefined;

function load(): Calls | null {
  if (calls !== undefined) return calls;
  try {
    const cg = koffi.load("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics");
    const cf = koffi.load("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation");
    koffi.struct("PrShieldRect", { x: "double", y: "double", width: "double", height: "double" });
    calls = {
      // i18n-exempt: a macOS function's signature
      copyWindows: cg.func("void *CGWindowListCopyWindowInfo(uint32_t option, uint32_t window)"),
      // i18n-exempt: a macOS function's signature
      count: cf.func("long CFArrayGetCount(void *array)"),
      // i18n-exempt: a macOS function's signature
      at: cf.func("void *CFArrayGetValueAtIndex(void *array, long index)"),
      // i18n-exempt: a macOS function's signature
      get: cf.func("void *CFDictionaryGetValue(void *dict, void *key)"),
      makeString: cf.func(
        // i18n-exempt: a macOS function's signature
        "void *CFStringCreateWithCString(void *allocator, const char *text, uint32_t encoding)",
      ),
      // i18n-exempt: a macOS function's signature
      number: cf.func("bool CFNumberGetValue(void *number, int type, _Out_ int64_t *out)"),
      string: cf.func(
        // i18n-exempt: a macOS function's signature
        "bool CFStringGetCString(void *text, _Out_ uint8_t *out, long size, uint32_t encoding)",
      ),
      rect: cg.func(
        // i18n-exempt: a macOS function's signature
        "bool CGRectMakeWithDictionaryRepresentation(void *dict, _Out_ PrShieldRect *out)",
      ),
      // i18n-exempt: a macOS function's signature
      release: cf.func("void CFRelease(void *value)"),
    };
  } catch {
    calls = null;
  }
  return calls;
}

const UTF8 = 0x08000100;
const SINT64_TYPE = 4;
const ON_SCREEN_ONLY = 1;
const NO_DESKTOP_ELEMENTS = 16;

/** The on-screen windows at the menu bar agent's layer and owner, with their bounds, or null when the calls did not load or failed. */
export function listWindows(): ListedWindow[] | null {
  if (hostPlatform() !== "darwin") return null;
  const api = load();
  if (!api) return null;
  const keys: unknown[] = [];
  const key = (text: string) => {
    const made = api.makeString(null, text, UTF8);
    // A key that could not be made is no handle: nothing is looked up with it or released.
    if (!made) throw new Error("no key");
    keys.push(made);
    return made;
  };
  let list: unknown;
  try {
    list = api.copyWindows(ON_SCREEN_ONLY | NO_DESKTOP_ELEMENTS, 0);
    if (!list) return null;
    const layerKey = key("kCGWindowLayer");
    const ownerKey = key("kCGWindowOwnerName");
    const boundsKey = key("kCGWindowBounds");
    const out: ListedWindow[] = [];
    const total = api.count(list);
    for (let index = 0; index < total; index++) {
      const dict = api.at(list, index);
      const layer = [0];
      const bounds: Record<string, number> = {};
      const owner = Buffer.alloc(256);
      const layerValue = api.get(dict, layerKey);
      if (!layerValue || !api.number(layerValue, SINT64_TYPE, layer)) continue;
      // Only a window at the agent's layer has its owner decoded, and only the agent's has its bounds.
      if (Number(layer[0]) !== SHIELD_LAYER) continue;
      const ownerValue = api.get(dict, ownerKey);
      if (!ownerValue || !api.string(ownerValue, owner, owner.length, UTF8)) continue;
      if (owner.toString("utf8").split("\0")[0] !== SHIELD_OWNER) continue;
      const boundsValue = api.get(dict, boundsKey);
      if (!boundsValue || !api.rect(boundsValue, bounds)) continue;
      out.push({
        layer: Number(layer[0] ?? 0),
        owner: owner.toString("utf8").split("\0")[0] ?? "",
        x: bounds.x ?? 0,
        y: bounds.y ?? 0,
        width: bounds.width ?? 0,
        height: bounds.height ?? 0,
      });
    }
    return out;
  } catch {
    return null;
  } finally {
    for (const made of keys) api.release(made);
    if (list) api.release(list);
  }
}

/**
 * One read of the window list, as an answer for any strip: whether the menu bar agent hides the
 * menu bar there. A list that cannot be read answers false, which leaves the work area's answer
 * as it was. The read is synchronous on the main process and runs only on events. It is not
 * bounded: a system call that hangs would hang it, and a read took 58 ms at worst with 604
 * windows open (docs/glance.md, "Hidden"), which is a measurement, not a maximum.
 */
export function menuBarShields(): (strip: Strip) => boolean {
  const windows = listWindows();
  return (strip) => (windows ? shieldOver(windows, strip) : false);
}
