import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { inLanguage } from "../../src/shared/i18n/current";
import { formatPercent } from "../../src/shared/i18n/format";
import * as m from "../../src/shared/i18n/messages.generated";
import { NEW_PROFILE_PRESET } from "../../src/shared/keyPresets";
import { presetKeymap } from "../../src/shared/keymap";
import { DEFAULT_AMBIENT_VOLUME, DEFAULT_APPEARANCE } from "../../src/shared/preferences";
import "../helpers/everyLanguage";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { commandSearch, focusOn, pressKey, pressWindowKey } from "./windowKeys";

const germanQuiet: string = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../src/shared/i18n/messages/de/activity.json"),
    "utf8",
  ),
).activityPanelQuiet;

/** A home with one crewmate around the first mate, whose long name is cut. */
function seededHome(language: "en" | "ar"): string {
  const userDataDir = scratchDir("infinitary-home-words-");
  const path = join(userDataDir, "shop");
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" });
  git("init", "--initial-branch=main", path);
  git(
    "-C",
    path,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "commit",
    "--allow-empty",
    "-m",
    "init",
  );
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "shop",
    path,
    name: "shop",
    setupKind: "init",
    origin: null,
    runsOn: null,
    delivery: "local-only",
    addedAt: Date.now(),
    key: "SHOP",
  });
  seedTask(new TaskService({ db, strict: true }), {
    id: "links",
    repoId: "shop",
    title: "Check every link on the documentation pages",
    goal: "No page links to a page that is gone.",
    status: "interrupted",
  });
  const settings = new SettingsStore(db);
  settings.setAppearance({ ...DEFAULT_APPEARANCE, language });
  settings.setKeymap({
    ...presetKeymap(NEW_PROFILE_PRESET),
    keys: { "firstmate.tap": [{ key: "F9" }] },
  });
  db.close();
  return userDataDir;
}

test("the collapsed Tasks counts draw their ring whole, and the first mate's tap command taps it", async () => {
  const launched = await launchApp({ withMockProvider: true, userDataDir: seededHome("en") });
  try {
    const { app, page } = launched;
    // The box around the counts clips them, so their ring is drawn inside their edge.
    const counts = page.locator("[data-panel-summary][tabindex='0']");
    await focusOn(counts, { focusVisible: true });
    await expect(counts).toHaveCSS("box-shadow", /inset/);

    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await expect(search.row("firstmate.tap")).toBeVisible();
    await pressKey(search.field, "Escape");
    await expect(search.field).toBeHidden();

    // An idle first mate also fidgets by itself after a while. A pointer on a
    // crewmate holds the stage's time still, so only the command can start one.
    // The command has a key here, since an open search lets the crewmate go.
    const character = page.getByRole("img", { name: m.crewFirstmateLabel({ state: "idle" }) });
    await expect(character).toBeVisible();
    const name = page.locator('[data-crew-model-name="links"]');
    await name.hover({ force: true });
    await expect(name).toHaveAttribute("aria-expanded", "true");
    await expect(character).toBeVisible();
    await pressWindowKey(app, "F9");
    await expect(
      page.getByRole("img", { name: m.crewFirstmateLabel({ state: "fidget" }) }),
    ).toBeVisible();
    await expect(name).toHaveAttribute("aria-expanded", "true");
  } finally {
    await launched.close();
  }
});

test("a cut English name keeps its dots at its end in Arabic", async () => {
  const launched = await launchApp({ withMockProvider: true, userDataDir: seededHome("ar") });
  try {
    const name = launched.page.locator('[data-crew-model-name="links"]');
    await expect(name).toContainText("…");
    await expect(launched.page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(name).toHaveCSS("direction", "ltr");
  } finally {
    await launched.close();
  }
});

test("German reads a quiet feed and the volume in German, and the slider's ring is round", async () => {
  const userDataDir = scratchDir("infinitary-home-words-");
  const db = openDatabase(userDataDir);
  new SettingsStore(db).setAppearance({ ...DEFAULT_APPEARANCE, language: "de" });
  db.close();
  const launched = await launchApp({ withMockProvider: true, userDataDir });
  try {
    const { app, page } = launched;
    // The Activity panel words itself in its frame, so the German word is read from its catalog.
    await expect(page.locator('[data-side-panel="activity"]')).toContainText(germanQuiet);
    // ⌥⌘P turns the music on, which shows the slider.
    await pressWindowKey(app, "P", ["alt", "meta"]);
    const control = page.locator("[data-ambient-control]");
    await expect(control).toContainText(
      inLanguage("de", () => formatPercent(DEFAULT_AMBIENT_VOLUME)),
    );
    // Round ends, as the pill around the slider has: a ring follows them.
    const roundEnds = await control
      .getByRole("slider", { includeHidden: true })
      .evaluate((node: HTMLElement) => {
        const radius = Number.parseFloat(getComputedStyle(node).borderTopLeftRadius);
        return radius >= node.offsetHeight / 2;
      });
    expect(roundEnds).toBe(true);
  } finally {
    await launched.close();
  }
});
