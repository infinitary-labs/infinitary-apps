import { ownWindowChannels } from "@shared/channels/ownWindow";
import { OWN_WINDOW_WORDS, type OwnWindowAsked } from "@shared/ownWindow";
import { describe, expect, it } from "vitest";
import type { BrowserViewer } from "./browser/browserViews";
import { OwnWindow } from "./ownWindow";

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
    expect(own.canCapturePanel()).toBe(false);
    own.here(old.viewer);
    expect(own.canCapturePanel()).toBe(false);
    await expect(
      own.ask({ kind: "capture-panel", panelId: "shaky", theme: "dark" }),
    ).rejects.toThrow(OWN_WINDOW_WORDS.captureUnavailable);
    expect(sent).toEqual([]);
    own.here(capable.viewer, true);
    expect(own.canCapturePanel()).toBe(true);
    old.drop();
    expect(own.canCapturePanel()).toBe(true);
    capable.drop();
    expect(own.canCapturePanel()).toBe(false);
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
