import type { CaptureKinds, CaptureStarted } from "@shared/capture";
import type { MicAccess } from "@shared/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, powerMonitor: {}, systemPreferences: {} }));

import { type Captor, Captures, LOCK_ASKED_MS } from "./capture";

/**
 * The approved plan for a card's camera and microphone, "What turns it off":
 * the computer locking or sleeping, the window going, and one capture at a
 * time on a computer; and its rule that only Allow opens a device.
 */

const BOTH: CaptureKinds = { camera: true, microphone: true };
const SOUND: CaptureKinds = { camera: false, microphone: true };

const computer = { camera: true, access: "granted" as MicAccess, locked: false };

class Window implements Captor {
  told: number[] = [];
  listeners = new Set<() => void>();
  ended = (id: number) => void this.told.push(id);
  onGone = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  go() {
    for (const listener of [...this.listeners]) listener();
  }
}

let captures: Captures;
const begin = (window: Window, kinds = BOTH): number => {
  const started: CaptureStarted = captures.begin(window, window, kinds);
  if (!started.ok) throw new Error(`refused: ${started.why}`);
  return started.id;
};

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(computer, { camera: true, access: "granted", locked: false });
  captures = new Captures({
    camera: () => computer.camera,
    access: () => computer.access,
    locked: () => computer.locked,
  });
});
afterEach(() => vi.useRealTimers());

describe("Captures", () => {
  it("lets the page open only the devices of the capture that runs", () => {
    expect(captures.allows("camera")).toBe(false);
    expect(captures.allows("microphone")).toBe(false);
    const window = new Window();
    const id = begin(window, SOUND);
    expect(captures.allows("microphone")).toBe(true);
    expect(captures.allows("camera")).toBe(false);
    captures.end(window, id);
    expect(captures.allows("microphone")).toBe(false);
  });

  it.each(["locked", "asleep"] as const)(
    "ends when the computer is %s, and starts none until it is back",
    (why) => {
      const window = new Window();
      const id = begin(window);
      captures.setAway(why, true);
      expect(captures.allows("camera")).toBe(false);
      expect(window.told).toEqual([id]);
      expect(captures.begin(window, window, BOTH)).toEqual({ ok: false, why: "locked" });
      captures.setAway(why, false);
      expect(captures.allows("camera")).toBe(false);
      begin(window);
      expect(captures.allows("camera")).toBe(true);
    },
  );

  it("stays shut when the computer wakes still locked", () => {
    const window = new Window();
    captures.setAway("locked", true);
    captures.setAway("asleep", true);
    captures.setAway("asleep", false);
    expect(captures.begin(window, window, BOTH)).toEqual({ ok: false, why: "locked" });
  });

  it("ends within a second of a lock no event names, as on Linux", () => {
    const window = new Window();
    const id = begin(window);
    computer.locked = true;
    vi.advanceTimersByTime(LOCK_ASKED_MS);
    expect(captures.allows("microphone")).toBe(false);
    expect(window.told).toEqual([id]);
  });

  it("ends when its window goes or loads again", () => {
    const window = new Window();
    begin(window);
    window.go();
    expect(captures.allows("camera")).toBe(false);
    expect(window.listeners.size).toBe(0);
  });

  it("runs one at a time: another window's capture ends the first and says so", () => {
    const [first, second] = [new Window(), new Window()];
    const id = begin(first);
    begin(second, SOUND);
    expect(first.told).toEqual([id]);
    expect(captures.allows("camera")).toBe(false);
    // The first window's own late end, or its closing, leaves the second's running.
    captures.end(first, id);
    first.go();
    expect(captures.allows("microphone")).toBe(true);
  });

  it("lets no window end another's", () => {
    const [mine, other] = [new Window(), new Window()];
    const id = begin(mine);
    captures.end(other, id);
    expect(captures.allows("camera")).toBe(true);
  });

  it("refuses a camera this computer does not offer, and a device the system keeps shut", () => {
    const window = new Window();
    computer.camera = false;
    expect(captures.begin(window, window, BOTH)).toEqual({ ok: false, why: "off" });
    computer.access = "denied";
    expect(captures.begin(window, window, SOUND)).toEqual({ ok: false, why: "off" });
    computer.access = "restricted";
    expect(captures.begin(window, window, SOUND)).toEqual({ ok: false, why: "managed" });
    expect(captures.allows("microphone")).toBe(false);
  });
});
