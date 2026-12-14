import { HOME_MOVE_ORDERS_IN_FLIGHT } from "@shared/homeMove";
import { vi } from "vitest";
import { Inflight } from "../../src/core/homeMove/packs";

export function holdPackWindow(atWindow: (admitted: number, held: number) => void) {
  const replies: (() => void)[] = [];
  let queued = 0;
  let active = 0;
  let opened = false;
  const open = () => {
    // Completed jobs from earlier in the copy no longer occupy the window.
    if (
      opened ||
      active + queued <= HOME_MOVE_ORDERS_IN_FLIGHT ||
      replies.length < HOME_MOVE_ORDERS_IN_FLIGHT
    )
      return;
    opened = true;
    atWindow(active, replies.length);
  };
  const run = Inflight.prototype.run;
  const watch = vi.spyOn(Inflight.prototype, "run").mockImplementation(function (
    this: Inflight,
    task,
  ) {
    let started = false;
    queued += 1;
    const scheduled = run.call(this, async () => {
      started = true;
      queued -= 1;
      active += 1;
      try {
        await task();
      } finally {
        active -= 1;
      }
    });
    open();
    return scheduled.finally(() => {
      if (!started) queued -= 1;
    });
  });
  return {
    watch,
    hold: async () => {
      if (opened) return;
      await new Promise<void>((release) => {
        replies.push(release);
        open();
      });
    },
    releaseFirst: () => replies.shift()?.(),
    releaseRest: () => {
      opened = true;
      for (const release of replies.splice(0)) release();
    },
  };
}
