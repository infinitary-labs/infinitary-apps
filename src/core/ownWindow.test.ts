import { OWN_WINDOW_WORDS, type OwnWindowAsked } from "@shared/ownWindow";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { contractChange } from "./connection/contractChanges";
import { OwnWindow } from "./ownWindow";

const CAPTURE_CHANGE = contractChange("own-window-capture-panel");

// INF-3660's plan, the rule the captain approved: a first mate a command started keeps the
// settings, and only this computer's window touches the desktop (docs/run.md, "The window
// opened beside it").
describe("this computer's window, as a first mate a command started asks it", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function connection(
    options: {
      changes?: readonly string[];
      live?: (channel: string, payload: unknown) => boolean;
    } = {},
  ) {
    const gone: (() => void)[] = [];
    const viewer: BrowserViewer = {
      show: () => {},
      onGone: (listener) => gone.push(listener),
      ...(options.changes === undefined ? {} : { changes: options.changes }),
      ...(options.live ? { live: options.live } : {}),
    };
    return {
      viewer,
      drop: () => {
        for (const listener of gone.splice(0)) listener();
      },
    };
  }

  function firstMate() {
    const sent: OwnWindowAsked[] = [];
    return { sent, own: new OwnWindow((asked) => sent.push(asked)) };
  }

  it("says plainly that no window is open to ask", async () => {
    const { own, sent } = firstMate();
    expect(own.open()).toBe(false);
    await expect(own.ask({ kind: "start-at-login" })).rejects.toThrow(OWN_WINDOW_WORDS.noWindow);
    expect(sent).toEqual([]);
  });

  it("asks the window that said it is open, and hears its answer alone", async () => {
    const { own, sent } = firstMate();
    const registered = connection();
    const other = connection();
    own.here(registered.viewer);
    expect(own.open()).toBe(true);
    const asked = own.ask({ kind: "start-at-login", set: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ask).toEqual({ kind: "start-at-login", set: true });
    // An answer to nothing asked, of another kind, or from another connection changes nothing.
    own.answer("nobody", { kind: "start-at-login", enabled: false }, registered.viewer);
    own.answer(sent[0]?.id ?? "", { kind: "choose-files", paths: [] }, registered.viewer);
    own.answer(sent[0]?.id ?? "", { kind: "start-at-login", enabled: false }, other.viewer);
    expect(own.pendingCount).toBe(1);
    own.answer(sent[0]?.id ?? "", { kind: "start-at-login", enabled: true }, registered.viewer);
    await expect(asked).resolves.toEqual({ kind: "start-at-login", enabled: true });
    expect(own.pendingCount).toBe(0);
  });

  it("passes on what the window could not do, in the window's words", async () => {
    const { own, sent } = firstMate();
    const registered = connection();
    own.here(registered.viewer);
    const asked = own.ask({ kind: "choose-files", multiple: false });
    own.answer(
      sent[0]?.id ?? "",
      { kind: "failed", message: "The picker could not open." },
      registered.viewer,
    );
    await expect(asked).rejects.toThrow("The picker could not open.");
  });

  it("forgets a window whose connection dropped, and ends what it was asked", async () => {
    const { own } = firstMate();
    const window = connection();
    own.here(window.viewer);
    const asked = own.ask({ kind: "choose-files", multiple: true });
    window.drop();
    await expect(asked).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
    expect(own.open()).toBe(false);
    expect(own.pendingCount).toBe(0);
    // The window opened again is asked on its new connection; the old one's drop is old news.
    const again = connection();
    own.here(again.viewer);
    window.drop();
    expect(own.open()).toBe(true);
  });

  it("checks advertised contract changes on the connected local window", () => {
    const { own } = firstMate();
    expect(own.has(CAPTURE_CHANGE)).toBe(false);

    // An older window over the wire lists no capture change.
    const older = connection({ changes: [] });
    own.here(older.viewer);
    expect(own.has(CAPTURE_CHANGE)).toBe(false);
    older.drop();

    // A current window lists the change in its hello.
    const current = connection({ changes: ["own-window-capture-panel"] });
    own.here(current.viewer);
    expect(own.has(CAPTURE_CHANGE)).toBe(true);
    current.drop();

    // An in-process viewer without `changes` is treated as current.
    own.here(connection().viewer);
    expect(own.has(CAPTURE_CHANGE)).toBe(true);
  });

  it("targets capture-panel asks directly via live transport when available and never broadcasts", async () => {
    const { own, sent } = firstMate();
    const liveFrames: { channel: string; payload: unknown }[] = [];
    const registered = connection({
      changes: ["own-window-capture-panel"],
      live: (channel, payload) => {
        liveFrames.push({ channel, payload });
        return true;
      },
    });
    const bystander = connection({ changes: ["own-window-capture-panel"] });
    own.here(registered.viewer);

    const shot = own.ask({ kind: "capture-panel", panelId: "clock", theme: "dark" });
    expect(sent).toEqual([]);
    expect(liveFrames).toHaveLength(1);
    expect(liveFrames[0]?.channel).toBe("inf:own-window:ask");
    const asked = liveFrames[0]?.payload as OwnWindowAsked;
    expect(asked.ask).toEqual({ kind: "capture-panel", panelId: "clock", theme: "dark" });

    // An unrelated viewer cannot answer the targeted capture ask.
    own.answer(
      asked.id,
      { kind: "capture-panel", result: { kind: "not-on-screen" } },
      bystander.viewer,
    );
    expect(own.pendingCount).toBe(1);

    own.answer(
      asked.id,
      {
        kind: "capture-panel",
        result: { kind: "captured", data: "iVBORw0KGgo=", width: 280, height: 120 },
      },
      registered.viewer,
    );
    await expect(shot).resolves.toEqual({
      kind: "capture-panel",
      result: { kind: "captured", data: "iVBORw0KGgo=", width: 280, height: 120 },
    });
    expect(own.pendingCount).toBe(0);

    // If the direct live send returns false (closed socket), the pending ask cleans up immediately.
    const closing = connection({
      changes: ["own-window-capture-panel"],
      live: () => false,
    });
    own.here(closing.viewer);
    await expect(
      own.ask({ kind: "capture-panel", panelId: "clock", theme: "light" }),
    ).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
    expect(own.pendingCount).toBe(0);
  });

  it("clears pending asks and timers on timeout, normal answer, and window drop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { own, sent } = firstMate();
    const registered = connection({ changes: ["own-window-capture-panel"] });
    own.here(registered.viewer);

    const timedOut = own.ask(
      { kind: "capture-panel", panelId: "clock", theme: "dark" },
      { timeoutMs: 15, timeoutMessage: OWN_WINDOW_WORDS.captureTimedOut },
    );
    const timedOutId = sent[0]?.id ?? "";
    expect(own.pendingCount).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    const rejected = expect(timedOut).rejects.toThrow(OWN_WINDOW_WORDS.captureTimedOut);
    vi.advanceTimersByTime(15);
    await rejected;
    expect(own.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // A subsequent live ask is unaffected by a late answer for the timed-out id, and clears its timer on answer.
    const next = own.ask(
      { kind: "capture-panel", panelId: "clock", theme: "light" },
      { timeoutMs: 50, timeoutMessage: OWN_WINDOW_WORDS.captureTimedOut },
    );
    const nextId = sent[1]?.id ?? "";
    expect(own.pendingCount).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    own.answer(
      timedOutId,
      { kind: "capture-panel", result: { kind: "not-on-screen" } },
      registered.viewer,
    );
    expect(own.pendingCount).toBe(1);
    own.answer(nextId, { kind: "capture-panel", result: { kind: "no-window" } }, registered.viewer);
    await expect(next).resolves.toEqual({
      kind: "capture-panel",
      result: { kind: "no-window" },
    });
    expect(own.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // Dropping the window also clears the pending ask and its timer.
    const dropped = own.ask(
      { kind: "capture-panel", panelId: "clock", theme: "dark" },
      { timeoutMs: 50, timeoutMessage: OWN_WINDOW_WORDS.captureTimedOut },
    );
    expect(own.pendingCount).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    registered.drop();
    await expect(dropped).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
    expect(own.pendingCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
