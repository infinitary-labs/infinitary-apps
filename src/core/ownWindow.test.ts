import { ownWindowChannels } from "@shared/channels/ownWindow";
import {
  OWN_WINDOW_WORDS,
  type OwnWindowAsked,
  ownWindowAnswerSchema,
  ownWindowFailure,
} from "@shared/ownWindow";
import { describe, expect, it, vi } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { OwnWindow, PANEL_CAPTURE_REPLY_LIMIT_MS } from "./ownWindow";

// INF-3660's plan, the rule the captain approved: a first mate a command started keeps the
// settings, and only this computer's window touches the desktop (docs/run.md, "The window
// opened beside it").
describe("this computer's window, as a first mate a command started asks it", () => {
  function connection() {
    const gone: (() => void)[] = [];
    const viewer: BrowserViewer = { show: () => {}, onGone: (listener) => gone.push(listener) };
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

  it("asks the window that said it is open, and hears its answer", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    expect(own.open()).toBe(true);
    const asked = own.ask({ kind: "start-at-login", set: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.ask).toEqual({ kind: "start-at-login", set: true });
    // An answer to nothing asked, or of another kind, changes nothing.
    own.answer("nobody", { kind: "start-at-login", enabled: false });
    own.answer(sent[0]?.id ?? "", { kind: "choose-files", paths: [] });
    own.answer(sent[0]?.id ?? "", { kind: "start-at-login", enabled: true });
    await expect(asked).resolves.toEqual({ kind: "start-at-login", enabled: true });
  });

  it("panel capture repair: accepts the old greeting and the capable window's greeting", () => {
    const request = ownWindowChannels["inf:own-window:here"].request;
    expect(request.safeParse([]).success).toBe(true);
    expect(request.safeParse([{ capturePanel: true }]).success).toBe(true);
  });

  it("panel capture repair: uses capture only while the connected window declares it", async () => {
    const { own, sent } = firstMate();
    const old = connection();
    const capable = connection();
    own.here(old.viewer);
    await expect(
      own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" }),
    ).rejects.toThrow(OWN_WINDOW_WORDS.captureUnavailable);
    expect(sent).toEqual([]);
    own.here(capable.viewer, true);
    old.drop();
    const asked = own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" });
    own.answer(sent[0]?.id ?? "", { kind: "capture-panel", picture: null }, capable.viewer);
    await expect(asked).resolves.toEqual({ kind: "capture-panel", picture: null });
    capable.drop();
    await expect(
      own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" }),
    ).rejects.toThrow(OWN_WINDOW_WORDS.noWindow);
  });

  it("panel capture repair: accepts the answer only from the asked window", async () => {
    const { own, sent } = firstMate();
    const window = connection();
    const other = connection();
    own.here(window.viewer, true);
    const asked = own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" });
    const id = sent[0]?.id ?? "";
    own.answer(id, { kind: "failed", message: "The other window has no panel." }, other.viewer);
    own.answer(id, { kind: "capture-panel", picture: null }, window.viewer);
    await expect(asked).resolves.toEqual({ kind: "capture-panel", picture: null });
  });

  it("panel capture repair: ends a capture when another window replaces the one asked", async () => {
    const { own, sent } = firstMate();
    const first = connection();
    const next = connection();
    own.here(first.viewer, true);
    const asked = own.ask({ kind: "capture-panel", panelId: "shaky", theme: "light" });
    own.here(next.viewer, true);
    own.answer(sent[0]?.id ?? "", { kind: "capture-panel", picture: null }, first.viewer);
    await expect(asked).rejects.toThrow(OWN_WINDOW_WORDS.windowLeft);
  });

  it("panel capture review: failures with unusable messages still satisfy the answer schema", () => {
    for (const error of [new Error(""), new Error("x".repeat(401))]) {
      const answer = ownWindowFailure(error);
      expect(ownWindowAnswerSchema.safeParse(answer).success).toBe(true);
      expect(answer.message).not.toBe("");
    }
  });

  it("panel capture review: an unanswered capture ends without timing out the picker", async () => {
    vi.useFakeTimers();
    try {
      const { own, sent } = firstMate();
      const window = connection();
      own.here(window.viewer, true);
      const capture = own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" });
      let captureOutcome: unknown;
      void capture.then(
        (answer) => {
          captureOutcome = answer;
        },
        (error) => {
          captureOutcome = error;
        },
      );
      const picker = own.ask({ kind: "choose-files", multiple: false });
      let pickerOutcome: unknown;
      void picker.then(
        (answer) => {
          pickerOutcome = answer;
        },
        (error) => {
          pickerOutcome = error;
        },
      );
      await vi.advanceTimersByTimeAsync(PANEL_CAPTURE_REPLY_LIMIT_MS);
      expect(captureOutcome).toEqual(new Error(OWN_WINDOW_WORDS.captureTimedOut));
      expect(pickerOutcome).toBeUndefined();
      own.answer(sent[1]?.id ?? "", { kind: "choose-files", paths: [] });
      await vi.advanceTimersByTimeAsync(0);
      expect(pickerOutcome).toEqual({ kind: "choose-files", paths: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("panel capture review: a failed send ends the request and its timer", async () => {
    vi.useFakeTimers();
    try {
      const own = new OwnWindow(() => {
        throw new Error("The connection is closed.");
      });
      own.here(connection().viewer, true);
      await expect(
        own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" }),
      ).rejects.toThrow("The connection is closed.");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes on what the window could not do, in the window's words", async () => {
    const { own, sent } = firstMate();
    own.here(connection().viewer);
    const asked = own.ask({ kind: "choose-files", multiple: false });
    own.answer(sent[0]?.id ?? "", { kind: "failed", message: "The picker could not open." });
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
    // The window opened again is asked on its new connection; the old one's drop is old news.
    const again = connection();
    own.here(again.viewer);
    window.drop();
    expect(own.open()).toBe(true);
  });
});
