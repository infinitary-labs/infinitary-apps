import { OWN_WINDOW_WORDS } from "@shared/ownWindow";
import type { PersonalSnapshot } from "@shared/personal/manifest";
import type { PanelMount } from "@shared/personal/mounts";
import { describe, expect, it } from "vitest";
import type { HostPanelCaptureOutcome } from "../host";
import { renderCaptureText } from "../pi/panelTools";
import { PanelBuildTools, type PanelBuildToolsHost } from "./panelBuildTools";
import { PanelMountsHolder } from "./panelMounts";

function captureHost(
  mounts: PanelMountsHolder,
  outcome: () => HostPanelCaptureOutcome,
): PanelBuildToolsHost {
  const snapshot: PersonalSnapshot = {
    extensions: [
      {
        id: "fresh",
        source: "yours",
        by: null,
        title: "Fresh",
        placement: { x: "left", y: "top" },
        order: 0,
        size: "content",
        present: true,
        ownPresence: false,
        moves: false,
        running: false,
        reads: [],
        sql: [],
        panel: null,
        frame: { version: "v1" },
        cardViews: [],
        cards: {},
        header: [],
        commands: [],
        server: null,
        error: null,
      },
    ],
    drafts: [],
  };
  return {
    options: {
      workspaceDir: "/tmp/unused",
      mounts,
      capture: { capturePanel: async () => outcome() },
    },
    enabled: () => true,
    refresh: async () => {},
    touched: async () => [],
    snapshot: () => snapshot,
    verdictOf: () => ({ error: null, stopped: null }),
    isLoaded: () => true,
    titleOf: () => "Fresh",
    railVersionOf: () => "v1",
    hold: () => {},
    placeIndex: () => "/tmp/unused-index",
  };
}

describe("PanelBuildTools.capture refusal classification", () => {
  it("reports missing desktop, live lookup mismatch on drawn mounts, Settings away, refused mounts, and capture failures distinctly", async () => {
    const mounts = new PanelMountsHolder();
    const noteMount = (mount: PanelMount) => mounts.note({ panels: [mount] });
    let currentOutcome: HostPanelCaptureOutcome = { kind: "no-window" };
    const tools = new PanelBuildTools(captureHost(mounts, () => currentOutcome));

    noteMount({
      id: "fresh",
      kind: "personal",
      version: "v1",
      state: "drawn",
      rail: "left",
      why: null,
    });

    // Missing desktop reports OWN_WINDOW_WORDS.noWindowForCapture, never the last mount report.
    const missingDesktop = await tools.capture("fresh", "t-split");
    expect(missingDesktop).toEqual({
      ok: false,
      id: "fresh",
      reason: OWN_WINDOW_WORDS.noWindowForCapture,
    });
    expect(renderCaptureText(missingDesktop)).not.toContain("not on screen");
    expect(renderCaptureText(missingDesktop)).not.toContain("drawn on the left rail");

    // Open window missing the panel box while the last mount report says `drawn` describes the live lookup failure.
    currentOutcome = { kind: "not-on-screen" };
    const staleDrawn = await tools.capture("fresh", "t-split");
    expect(staleDrawn.ok).toBe(false);
    if (staleDrawn.ok) throw new Error("expected stale drawn lookup to fail");
    expect(staleDrawn.reason).toContain("could not be found in the open desktop window");
    expect(staleDrawn.reason).not.toContain("is not on screen: drawn on the left rail");

    // Real explanations (Settings hiding the rails, refused panel) retain their specific wording.
    noteMount({
      id: "fresh",
      kind: "personal",
      version: "v1",
      state: "drawn",
      rail: "left",
      away: "settings",
      why: null,
    });
    const settingsAway = await tools.capture("fresh", "t-split");
    expect(settingsAway).toMatchObject({ ok: false, id: "fresh" });
    expect(settingsAway.ok ? "" : settingsAway.reason).toContain(
      '"fresh" is not on screen: drawn on the left rail; the captain has Settings open',
    );

    noteMount({
      id: "fresh",
      kind: "personal",
      version: "v1",
      state: "refused",
      rail: null,
      why: "already held by the app's panel",
    });
    const refused = await tools.capture("fresh", "t-split");
    expect(refused).toEqual({
      ok: false,
      id: "fresh",
      reason: '"fresh" is not on screen: refused: already held by the app\'s panel',
    });

    // Transport/render failures surface cleanly with trailing periods trimmed once.
    noteMount({
      id: "fresh",
      kind: "personal",
      version: "v1",
      state: "drawn",
      rail: "left",
      why: null,
    });
    currentOutcome = { kind: "failed", message: "The desktop window closed mid-capture." };
    const failed = await tools.capture("fresh", "t-split");
    expect(failed).toEqual({
      ok: false,
      id: "fresh",
      reason: "The desktop window closed mid-capture",
    });
    expect(renderCaptureText(failed)).toBe(
      'Could not capture "fresh": The desktop window closed mid-capture.',
    );
  });
});
