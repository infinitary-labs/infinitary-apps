import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { Scheduler } from "../../src/core/orchestrator/scheduler";
import { openDatabase } from "../../src/core/storage/db";
import { ScheduleStore } from "../../src/core/storage/scheduleStore";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { launchSignedInClaude } from "./claudeAccount";
import { panelBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { writeMockClaudeClient } from "./mockClaudeClient";
import { seedPersonalWorkspace } from "./personalFixtures";
import { heroShot } from "./pictures";
import { seedQuotaFixture } from "./quotaFixtures";
import { settingsSection } from "./settings";
import { focusOn, pressKey, runFromSearch, typeInto, untilFocused } from "./windowKeys";

/**
 * The Time format choice (docs/i18n.md, "Dates and times"): a person who picks
 * the 24-hour clock sees Automation's time field and its next-run preview on
 * it, a time typed there reads on either clock, a change made from another
 * surface redraws the times without losing an unsaved rule, the pick on the
 * Appearance row reaches the Automation panel and the Weekly limits reset
 * lines with no restart, and it is still chosen after a restart.
 *
 * - Data: the editor journeys draft a rule and save nothing; the panel journey seeds a once-rule through the Scheduler; the limits journey seeds a signed-in Claude account and a quota reading that resets at 12:37 UTC today, plus the quota-glance personal panel.
 * - Completion signal: the time field's text and the When caption's words; the panel's next-run text; the meter's reset words; the appearance read back after a restart.
 * - Platform prerequisites: the hermetic launcher; the computer's locale is English (US), a 12-hour clock.
 * - Shared resources: none; each journey has its own userData and HOME.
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

// The captain's ask: every time in the panels on the 24-hour clock. A pick on the
// Appearance row reaches the panel's own page with no restart.
test("the Appearance row's choice writes the Automation panel's next run", async () => {
  const userDataDir = scratchDir("infinitary-time-format-panel-");
  const db = openDatabase(userDataDir);
  const scheduler = new Scheduler({
    store: new ScheduleStore(db),
    notify: () => null,
    broadcastEvent: () => {},
  });
  const at = new Date();
  at.setUTCDate(at.getUTCDate() + 5);
  at.setUTCHours(14, 5, 0, 0);
  scheduler.create({ kind: "once", at: at.getTime() }, "Audit the dependencies.", true, "Audit");
  db.close();
  launched = await launchApp({ userDataDir, env: { TZ: "UTC" } });
  const { page } = launched;
  const panel = page.locator('[data-side-panel="automation"]');
  await expect(panel).toBeAttached({ timeout: 30_000 });
  await panel.getByRole("button", { name: /^Expand / }).click();
  const body = panelBody(page, "automation").locator("body");

  const pick = async (label: "24-hour" | "12-hour") => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Appearance", exact: true }).click();
    const choice = page
      .getByRole("radiogroup", { name: "Time format", exact: true })
      .getByRole("radio", { name: label, exact: true });
    await choice.check();
    await expect(choice).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
  };

  await pick("12-hour");
  await expect(body).toContainText(/2:05\s?PM/i);
  await pick("24-hour");
  await expect(body).toContainText("14:05");
  await expect(body).not.toContainText(/PM/i);
  await pick("12-hour");
  await expect(body).toContainText(/2:05\s?PM/i);
});

test("the chosen clock is still chosen after the app restarts", async () => {
  const userDataDir = scratchDir("infinitary-time-format-restart-");
  const first = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await first.page.evaluate(async () => {
      const saved = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...saved, timeFormat: "24h" });
    });
  } finally {
    await first.close();
  }
  launched = await launchApp({ userDataDir, withMockProvider: true });
  await expect
    .poll(() =>
      launched?.page.evaluate(
        async () => (await window.infinitary.settings.getAppearance()).timeFormat,
      ),
    )
    .toBe("24h");
});

// The captain's ask names the monitoring panels. The personal quota-glance panel draws the
// reset words the window words from the saved moment when it presents the reading. The panel
// mounts afresh when Settings closes after each pick; a clock change made while it shows
// (here through setAppearance, as the first mate's action or another window makes it) must
// redraw it with no remount from outside. The Settings allowance meter words the same moment itself.
test("the Appearance row's choice writes the Weekly limits panel's and the Settings meter's reset time", async () => {
  const accountId = "acct_clock1";
  const now = Date.now();
  // A fixed 12:37 on today's UTC day: the line is a clock time, never a weekday, and its
  // minutes are never :00, which clockTime leaves out on the 12-hour clock.
  const reset = new Date(now);
  reset.setUTCHours(12, 37, 0, 0);
  const resetsAtMs = reset.getTime();
  const twentyFour = "resets 12:37";
  const twelve = "resets 12:37pm";
  const fixtureDir = seedQuotaFixture(scratchDir("infinitary-time-format-quota-"), {
    generatedAt: new Date(now).toISOString(),
    fetchedAt: now,
    providers: [
      {
        provider: "claude",
        label: "Claude",
        accountId,
        accountLabel: "Personal Max",
        plan: "Max",
        status: "ok",
        stale: false,
        windows: [
          {
            id: "seven_day",
            label: "weekly",
            percentRemaining: 41,
            pace: "behind",
            resetText: "resets Mon",
            resetsAtMs,
            windowSeconds: 604_800,
          },
        ],
      },
    ],
  });
  const userDataDir = scratchDir("infinitary-time-format-limits-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests", "fixtures", "personal-skills", "quota-glance"),
    "quota-glance",
  );
  seedAccountStore(userDataDir, "anthropic-claude", accountId, { recursive: true, mode: 0o700 });
  seedAccountRegistry(
    userDataDir,
    [
      {
        id: accountId,
        providerId: "anthropic-claude",
        kind: "subscription_oauth",
        label: "Personal Max",
        enabled: true,
        createdAt: Date.parse("2026-08-01T00:00:00Z"),
      },
    ],
    {},
  );
  launched = await launchSignedInClaude(accountId, {
    withMockProvider: true,
    userDataDir,
    env: {
      TZ: "UTC",
      INFINITARY_QUOTA_FIXTURE_DIR: fixtureDir,
      INFINITARY_CLAUDE_CLI: writeMockClaudeClient(scratchDir("infinitary-claude-stub-")),
    },
  });
  const { page } = launched;
  const panel = page.locator('[data-side-panel="quota-glance"]');
  await expect(panel).toBeAttached({ timeout: 30_000 });
  const settingsMeter = page
    .locator(`[data-account-row="${accountId}"]`)
    .getByTestId("quota-micro-meter");
  const panelMeter = panelBody(page, "quota-glance").getByTestId("quota-micro-meter");

  const pick = async (label: "24-hour" | "12-hour", words: string) => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Appearance", exact: true }).click();
    const choice = page
      .getByRole("radiogroup", { name: "Time format", exact: true })
      .getByRole("radio", { name: label, exact: true });
    await choice.check();
    await expect(choice).toBeChecked();
    await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
    await expect(settingsMeter).toHaveAttribute("aria-label", new RegExp(`${words}$`));
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    await expect(panelMeter).toHaveAttribute("aria-label", new RegExp(`${words}$`));
  };

  await pick("24-hour", twentyFour);
  await pick("12-hour", twelve);

  await page.evaluate(async () => {
    const saved = await window.infinitary.settings.getAppearance();
    await window.infinitary.settings.setAppearance({ ...saved, timeFormat: "24h" });
  });
  await expect(panel).toBeVisible();
  await expect(panelMeter).toHaveAttribute("aria-label", new RegExp(`${twentyFour}$`));
});
