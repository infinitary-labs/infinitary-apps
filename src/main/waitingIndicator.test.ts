import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JoinedHome } from "@core/devices/joinedHome";
import { openInMemoryDatabase } from "@core/storage/db";
import { SettingsStore } from "@core/storage/settingsStore";
import { DEFAULT_LAYOUT } from "@shared/preferences";
import { expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { ViewLook } from "./view/viewLook";

// The Appearance switch and width belong to this Mac and must survive a save from an older window.
it("preserves a Mac's indicator separately from the strict look an earlier app reads", () => {
  const db = openInMemoryDatabase();
  try {
    const store = new SettingsStore(db);
    store.setAppearance({ theme: "light", waitingIndicator: { enabled: true, width: 125 } });
    store.setAppearance({ theme: "dark", size: 110 });
    const saved = new SettingsStore(db).getAppearance();
    expect(saved).toMatchObject({
      theme: "dark",
      size: 110,
      waitingIndicator: { enabled: true, width: 125 },
    });
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("appearance") as {
      value: string;
    };
    expect(JSON.parse(row.value)).not.toHaveProperty("waitingIndicator");
  } finally {
    db.close();
  }
});

it("starts a viewing Mac with no indicator and keeps its own chosen width after reopening", () => {
  const dir = scratchDir("view-waiting-counts-");
  const open = () => new ViewLook(new JoinedHome(dir), () => {});
  const view = open();
  view.seed({
    appearance: { theme: "light", waitingIndicator: { enabled: true, width: 140 } },
    layout: DEFAULT_LAYOUT,
  });
  expect(view.get().appearance.waitingIndicator).toBeUndefined();
  view.setAppearance({ ...view.get().appearance, waitingIndicator: { enabled: true, width: 115 } });
  const reloaded = open().get().appearance;
  expect(reloaded).toMatchObject({
    theme: "light",
    waitingIndicator: { enabled: true, width: 115 },
  });
  expect(
    JSON.parse(readFileSync(join(dir, "appearance.json"), "utf8")).appearance,
  ).not.toHaveProperty("waitingIndicator");
});
