import { LOCAL_CLIENT } from "@core/connection/connection";
import { HomeLink } from "@core/devices/homeLink";
import { WINDOW_ASK_LIVE } from "@shared/windowAsks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalWindow } from "./localWindow";

afterEach(() => {
  vi.useRealTimers();
});

// INF-4680's window-first cut, "notice the first mate at once": the window waited up to a
// second after its first mate's door opened, because it dialed only once a second after its
// first three tries.
describe("the window on its first mate's own computer while the first mate starts", () => {
  it("dials the door again within a tenth of a second wherever in the start it opens", async () => {
    vi.useFakeTimers();
    const dials: number[] = [];
    const window = new LocalWindow({
      door: "/no/door/yet",
      broadcast: () => {},
      link: (options) =>
        new HomeLink({
          ...options,
          dial: async () => {
            dials.push(Date.now());
            throw new Error("The first mate on this computer is not open.");
          },
        }),
    });
    const startedAt = Date.now();
    try {
      // The door opens anywhere in a first mate's start of several seconds.
      for (const opensAt of [400, 1_300, 2_950, 4_700, 8_000]) {
        await vi.advanceTimersByTimeAsync(startedAt + opensAt - Date.now());
        await vi.advanceTimersByTimeAsync(100);
        expect(
          dials.some((at) => at > startedAt + opensAt && at <= startedAt + opensAt + 100),
        ).toBe(true);
      }
    } finally {
      window.close();
    }
  });
});

// The approved plan for moving the window by voice: this window answers the
// first mate's ask for a window command from the shell page, and says so in
// plain words when no page is there to ask.
describe("the window command the first mate asks of this computer's window", () => {
  const ask = (id: string, channel: string, args: unknown[]) => ({
    id,
    deviceId: LOCAL_CLIENT,
    channel,
    args,
  });

  it("answers a run with what the page answered, and a list the same way", async () => {
    const answers: unknown[][] = [];
    let onLive: ((channel: string, payload: unknown) => void) | undefined;
    const asked: unknown[] = [];
    const window = new LocalWindow({
      door: "/no/door",
      broadcast: () => {},
      windowRuns: async (page) => {
        asked.push(page);
        return page.kind === "run" ? { ran: true, message: "ran" } : { commands: [] };
      },
      link: (options) => {
        onLive = options.onLive;
        return {
          start: () => {},
          close: () => {},
          invoke: async (channel: string, args: unknown[]) => {
            answers.push([channel, ...args]);
            return { ok: true };
          },
          state: () => ({ contact: "in-reach" }),
        } as never;
      },
    });
    try {
      onLive?.(WINDOW_ASK_LIVE, ask("one", "inf:window:run", ["settings.open"]));
      onLive?.(WINDOW_ASK_LIVE, ask("two", "inf:window:commands", []));
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      expect(asked).toEqual([{ kind: "run", command: "settings.open" }, { kind: "list" }]);
      expect(answers).toEqual([
        ["inf:view:answer", "one", { ok: true, result: { ran: true, message: "ran" } }],
        ["inf:view:answer", "two", { ok: true, result: { commands: [] } }],
      ]);
    } finally {
      window.close();
    }
  });

  it("says no page is open when this window has none to ask", async () => {
    const answers: unknown[][] = [];
    let onLive: ((channel: string, payload: unknown) => void) | undefined;
    const window = new LocalWindow({
      door: "/no/door",
      broadcast: () => {},
      link: (options) => {
        onLive = options.onLive;
        return {
          start: () => {},
          close: () => {},
          invoke: async (channel: string, args: unknown[]) => {
            answers.push([channel, ...args]);
            return { ok: true };
          },
          state: () => ({ contact: "in-reach" }),
        } as never;
      },
    });
    try {
      onLive?.(WINDOW_ASK_LIVE, ask("one", "inf:window:run", ["settings.open"]));
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      expect(answers[0]?.[2]).toMatchObject({ ok: false });
    } finally {
      window.close();
    }
  });
});
