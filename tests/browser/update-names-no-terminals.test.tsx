import type { PersonTerminal } from "@shared/personTerminals";
import { TERMINAL_HOME_ID } from "@shared/terminalStep";
import type { UpdateStatus } from "@shared/update";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { UpdatePanel } from "../../src/renderer/src/app/UpdateIndicator";
import {
  followTerminals,
  usePersonTerminals,
} from "../../src/renderer/src/terminals/personTerminals";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";

// docs/terminals.md, "Where a terminal lives": terminals run on through an
// update, so its step names none beside the button.

const NOW = 1_800_000_000_000;
const OFFERED: UpdateStatus = {
  currentVersion: "0.8.20",
  channel: "stable",
  latestVersion: "0.8.21",
  updateAvailable: true,
  releaseUrl: null,
  upgradeCommand: "",
  checkedAt: NOW,
  phase: "idle",
  install: { asksPassword: false, restarts: true },
  channelChoice: true,
};

const terminal = (run: string, more: Partial<PersonTerminal>): PersonTerminal => ({
  run,
  computer: TERMINAL_HOME_ID,
  name: "Studio",
  folder: "/srv/shop",
  home: false,
  shell: "zsh",
  startedAt: NOW,
  ...more,
});

test("an update names no open terminal beside its button", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:terminal:list", {
    terminals: [terminal("shop", { project: "Shop" }), terminal("home", { home: true })],
  });
  Object.assign(window, { infinitary: bridge.api });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const unfollow = await followTerminals();
  try {
    await expect.poll(() => usePersonTerminals.getState().terminals?.length).toBe(2);
    root.render(<UpdatePanel status={OFFERED} now={NOW} onAction={() => {}} />);
    await expect.poll(() => host.querySelector("button")).not.toBeNull();
    await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
    expect(host.textContent).toContain("0.8.21");
    expect(host.textContent).not.toContain("Shop");
    expect(host.textContent).not.toContain("Studio");
  } finally {
    unfollow();
    root.unmount();
    host.remove();
  }
});
