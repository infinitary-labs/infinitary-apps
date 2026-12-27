import { describe, expect, it, vi } from "vitest";
import { giveFrontBack, type WinEventCalls, watchFront } from "./windowsFront";

// docs/card-overlay.md, "On Windows": as the panel goes, the window in front at the key gets the
// front back, only while that very window still exists under the same process.

/** A desktop of open windows by handle, each with the process that owns it, as user32 answers. */
function desktop(open: Record<number, number>) {
  const fronted: number[] = [];
  return {
    fronted,
    calls: {
      ownerOf: (window: number, pid: number[]) => {
        const owner = open[window];
        if (owner === undefined) return 0;
        pid[0] = owner;
        return 7;
      },
      setForeground: (window: number) => {
        fronted.push(window);
        return 1;
      },
    },
  };
}

describe("giveFrontBack", () => {
  it("puts the same window in front again", () => {
    const d = desktop({ 6699: 4120 });
    giveFrontBack({ window: 6699, pid: 4120 }, d.calls);
    expect(d.fronted).toEqual([6699]);
  });

  it("leaves a window that closed meanwhile gone", () => {
    const d = desktop({ 15437: 900 });
    giveFrontBack({ window: 6699, pid: 4120 }, d.calls);
    expect(d.fronted).toEqual([]);
  });

  it("leaves alone a handle Windows gave another process's window", () => {
    const d = desktop({ 6699: 5532 });
    giveFrontBack({ window: 6699, pid: 4120 }, d.calls);
    expect(d.fronted).toEqual([]);
  });
});

// Review of the glance change, item 10: Windows says when a program takes the front or goes full screen, so
// the glance listens instead of looking on a timer (docs/glance.md, "On Windows").
describe("watchFront", () => {
  function windowEvents(front: number) {
    const handlers = new Map<number, (event: number, window: number, object: number) => void>();
    const unhooked: unknown[] = [];
    const calls: WinEventCalls = {
      hook: (first, _last, handler) => {
        handlers.set(first, handler);
        return first;
      },
      unhook: (hook) => void unhooked.push(hook),
      foreground: () => front,
    };
    const queue: (() => void)[] = [];
    return { calls, handlers, unhooked, queue, later: (run: () => void) => void queue.push(run) };
  }
  const FOREGROUND = 0x0003;
  const LOCATION = 0x800b;

  it("tells once for a burst, when another window takes the front", () => {
    const w = windowEvents(500);
    const changed = vi.fn();
    watchFront(changed, w.calls, w.later);
    w.handlers.get(FOREGROUND)?.(FOREGROUND, 900, 0);
    w.handlers.get(FOREGROUND)?.(FOREGROUND, 901, 0);
    expect(w.queue).toHaveLength(1);
    w.queue[0]?.();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("tells when the window in front resizes, as a program going full screen does, and not for another window or object", () => {
    const w = windowEvents(500);
    const changed = vi.fn();
    watchFront(changed, w.calls, w.later);
    const location = w.handlers.get(LOCATION);
    location?.(LOCATION, 777, 0);
    location?.(LOCATION, 500, -2);
    expect(w.queue).toHaveLength(0);
    location?.(LOCATION, 500, 0);
    w.queue[0]?.();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("lets both hooks go when stopped, and tells nothing after", () => {
    const w = windowEvents(500);
    const changed = vi.fn();
    const stop = watchFront(changed, w.calls, w.later);
    w.handlers.get(FOREGROUND)?.(FOREGROUND, 900, 0);
    stop();
    expect(w.unhooked).toEqual([FOREGROUND, LOCATION]);
    w.queue[0]?.();
    expect(changed).not.toHaveBeenCalled();
  });
});
