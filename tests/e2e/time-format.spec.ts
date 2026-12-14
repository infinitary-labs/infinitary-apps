import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { conversation } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { heroShot } from "./pictures";
import { settingsSection } from "./settings";
import { shownCard } from "./stack";
import { focusOn, pressKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

/**
 * The Time format choice (docs/i18n.md, "Dates and times"): a person who picks
 * the 24-hour clock sees Automation's time field and its next-run preview on
 * it, a time typed there reads on either clock, and a change made from another
 * surface redraws the times without losing an unsaved rule.
 *
 * - Data: none before the launch; the rule is only drafted.
 * - Completion signal: the time field's text and the When caption's words.
 * - Platform prerequisites: the hermetic launcher; the computer's locale is English (US), a 12-hour clock.
 * - Shared resources: none; its own userData and HOME.
 */

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("the chosen clock writes Automation's times and a clock change keeps the draft", async () => {
  launched = await launchApp({
    userDataDir: scratchDir("infinitary-time-format-"),
    withMockProvider: true,
    // A neutral zone keeps this computer's own out of the release picture.
    env: { TZ: "UTC" },
  });
  const { app, page } = launched;
  const choose = (timeFormat: "24h" | "12h" | undefined) =>
    page.evaluate(async (next) => {
      const saved = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...saved, timeFormat: next });
    }, timeFormat);

  await choose("24h");
  await runFromSearch(app, page, "settings.automation");
  const tab = settingsSection(page, "automation");
  const create = tab.locator("[data-automation-new]");
  await untilFocused(create);
  await pressKey(create, "Enter");
  const sheet = tab.locator('[data-automation-sheet="new"]');
  const name = sheet.locator("#automation-name");
  await focusOn(name);
  await typeInto(name, "Morning round");

  const time = sheet.locator("[data-automation-time]");
  const caption = sheet.locator("[data-automation-when-caption]");
  await expect(sheet.locator("#automation-when")).toHaveValue("daily");
  await expect(time).toHaveValue("09:00");
  await focusOn(time);
  await pressKey(time, "ControlOrMeta+a");
  await typeInto(time, "2 pm");
  await focusOn(name);
  await expect(time).toHaveValue("14:00");
  await expect(caption).toContainText("14:00");
  await expect(caption).not.toContainText(/\b[AP]M\b/);

  // A clock change from elsewhere leaves the unsaved rule and its text where they were.
  await choose("12h");
  await expect(time).toHaveValue("2:00 PM");
  await expect(caption).toContainText("2:00 PM");
  await expect(name).toHaveValue("Morning round");

  await choose("24h");
  await expect(time).toHaveValue("14:00");
  await expect(name).toHaveValue("Morning round");

  await focusOn(time);
  await pressKey(time, "ControlOrMeta+a");
  await typeInto(time, "7:60");
  await focusOn(name);
  await expect(time).toHaveAttribute("aria-invalid", "true");

  await focusOn(time);
  await pressKey(time, "ControlOrMeta+a");
  await typeInto(time, "0905");
  await focusOn(name);
  await expect(time).toHaveValue("09:05");
  await expect(time).not.toHaveAttribute("aria-invalid", "true");

  await heroShot(app, page, { region: time, anchors: [name, caption], name: "time-format" });
});

const setClock = (page: LaunchedApp["page"], timeFormat: "24h" | "12h", language?: string) =>
  page.evaluate(
    async ([next, speak]) => {
      const saved = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({
        ...saved,
        timeFormat: next as "24h" | "12h",
        ...(speak ? { language: speak } : {}),
      });
    },
    [timeFormat, language] as const,
  );

test("a time field reads back the times its own language writes", async () => {
  launched = await launchApp({
    userDataDir: scratchDir("infinitary-time-format-ko-"),
    withMockProvider: true,
    env: { TZ: "UTC" },
  });
  const { app, page } = launched;
  // Settings stays open through the language change, so the English search finds it first.
  await runFromSearch(app, page, "settings.automation");
  await setClock(page, "12h", "ko");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  // The language change draws Settings again from its first section.
  await page.getByRole("tab", { name: "자동화", exact: true }).click();
  const tab = settingsSection(page, "automation");
  const create = tab.locator("[data-automation-new]");
  await create.click();
  const sheet = tab.locator('[data-automation-sheet="new"]');
  const time = sheet.locator("[data-automation-time]");
  await expect(time).toHaveValue("오전 9:00");
  await focusOn(time);
  await pressKey(time, "ControlOrMeta+a");
  await typeInto(time, "오후 2:05");
  await focusOn(sheet.locator("#automation-name"));
  await expect(time).toHaveValue("오후 2:05");
  await expect(time).not.toHaveAttribute("aria-invalid", "true");
});

test("a clock change made while the conversation shows redraws its times", async () => {
  const userDataDir = scratchDir("infinitary-time-format-stage-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const task = seedTask(tasks, { id: "task-clock", title: "Write the guide", status: "idle" });
  new CardStore(db).upsert({
    id: "clock-1",
    title: "Approve the outline",
    body: "<p>Approve the outline</p>",
    author: "crewmate",
    meta: "crewmate",
    taskId: task.id,
    priority: 20,
    status: "ready",
    actions: [{ id: "yes", label: "Approve", default: true }],
    createdAt: Date.now(),
  });
  db.close();
  launched = await launchApp({ userDataDir, withMockProvider: true, env: { TZ: "UTC" } });
  const { app, page } = launched;
  await setClock(page, "12h");
  await shownCard(page, "Approve the outline")
    .locator("[data-card-actions] button", { hasText: "Approve" })
    .click();
  await runFromSearch(app, page, "views.right");
  await runFromSearch(app, page, "views.right");
  const shown = conversation(page);
  await expect(shown).toBeVisible();
  await expect(shown).toContainText(/\d{1,2}:\d{2}\s[AP]M/);
  await setClock(page, "24h");
  await expect(shown).not.toContainText(/\d\s[AP]M/);
  await expect(shown).toContainText(/\d{2}:\d{2}/);
});

test("a clock change made while the card list shows redraws its arrival times", async () => {
  const userDataDir = scratchDir("infinitary-time-format-list-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  for (const id of ["list-a", "list-b"]) {
    const task = seedTask(tasks, { id: `task-${id}`, title: `Task ${id}`, status: "idle" });
    cards.upsert({
      id,
      title: `Approve ${id}`,
      body: `<p>${id}</p>`,
      author: "crewmate",
      meta: "crewmate",
      taskId: task.id,
      priority: 20,
      status: "ready",
      actions: [{ id: "yes", label: "Approve", default: true }],
      createdAt: Date.now(),
    });
  }
  db.close();
  launched = await launchApp({ userDataDir, withMockProvider: true, env: { TZ: "UTC" } });
  const { app, page } = launched;
  await setClock(page, "12h");
  await runFromSearch(app, page, "views.left");
  const rows = page.locator("[data-card-list-resting]").getByRole("option");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText(/\d{1,2}:\d{2}\s[AP]M/);
  await setClock(page, "24h");
  await expect(rows.first()).not.toContainText(/\d\s[AP]M/);
  await expect(rows.first()).toContainText(/\d{2}:\d{2}/);
});
