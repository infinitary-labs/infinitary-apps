import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { PERSONAL_RESOURCES_WORDS } from "../../src/renderer/src/settings/subscriptionsWords";
import { scratchDir } from "../helpers/scratchDirs";
import { personalResourcesHome, personalResourcesWithPluginHome } from "./homeFixtures";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { crewmateToolNames } from "./providerRequest";
import { readSavedData } from "./savedData";
import { assertReadableSettingsFeedback, REFUSAL, refuseNext, settingRow } from "./settings";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

const PERSONAL_MARKER = "Personal local tone marker: use short sentences.";
const SKILL_NAME = "personal-local-rivets";
/**
 * A wait that spans a whole crew start: the first mate's turn, the kind
 * classifier, the working copy, the crewmate's session and its first model
 * request. On a hosted 4-core Linux runner that took 1.9 s alone and 7.2 s
 * while three other journeys' apps started their crews in the same seconds,
 * past Playwright's 5 s default. The load clock barely lengthened that
 * default, since the one-minute load it reads lags such a burst at a run's start.
 */
const CREW_START_WAIT = { timeout: 30_000 };

/** The journey `docs/personal-resources.md` names under "Checks". */
test("a person opts in by keyboard, new crew receives local resources and the choice survives restart", async () => {
  let launched = await launchApp({
    withMockProvider: true,
    prepareHome: personalResourcesHome(PERSONAL_MARKER, SKILL_NAME),
  });
  const { userDataDir, homeDir } = launched;
  try {
    const crewRequests = () =>
      launched.mockProvider
        ?.requestBodies()
        .filter((body) => crewmateToolNames(body).includes("report")) ?? [];
    const send = async (title: string) => {
      const field = promptInput(launched.page);
      await field.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
      await pressKey(field, "Enter");
    };
    await send("Isolated crew example");
    await expect.poll(() => crewRequests().length, CREW_START_WAIT).toBeGreaterThan(0);
    expect(
      crewRequests().every((body) => !body.includes(PERSONAL_MARKER) && !body.includes(SKILL_NAME)),
    ).toBe(true);
    await pressWindowKey(launched.app, ",", ["meta"]);
    const intelligence = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(intelligence);
    await pressKey(intelligence, "Enter");
    const toggle = settingRow(launched.page, "personal-resources").getByRole("switch", {
      name: PERSONAL_RESOURCES_WORDS.title,
    });
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await focusOn(toggle);
    await expect(toggle).toBeFocused();
    await pressKey(toggle, "Space");
    await expect(toggle).toBeChecked();
    await expect
      .poll(() =>
        readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalResourcesEnabled()),
      )
      .toBe(true);
    await pressWindowKey(launched.app, "Escape");
    await send("Personal crew example");
    await expect
      .poll(
        () =>
          crewRequests().some(
            (body) => body.includes(PERSONAL_MARKER) && body.includes(SKILL_NAME),
          ),
        CREW_START_WAIT,
      )
      .toBe(true);
    const requests = crewRequests();
    writeFileSync(
      test.info().outputPath("served-personal-resources.json"),
      JSON.stringify({ enabled: true, requests }, null, 2),
    );
    await launched.close();
    launched = await launchApp({ userDataDir, homeDir, withMockProvider: true });
    await pressWindowKey(launched.app, ",", ["meta"]);
    const reopenedIntelligence = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(reopenedIntelligence);
    await pressKey(reopenedIntelligence, "Enter");
    const restored = settingRow(launched.page, "personal-resources").getByRole("switch", {
      name: PERSONAL_RESOURCES_WORDS.title,
    });
    await expect(restored).toBeChecked();
    await expect(restored).toBeEnabled();
    await refuseNext(launched.app, "inf:settings:personal-resources:set");
    await focusOn(restored);
    await pressKey(restored, "Space");
    await assertReadableSettingsFeedback(
      settingRow(launched.page, "personal-resources").getByRole("alert"),
      REFUSAL,
    );
    await expect(restored).toBeChecked();
    await regionShot(
      settingRow(launched.page, "personal-resources"),
      test.info().outputPath("refused-save.png"),
    );
    expect(
      readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalResourcesEnabled()),
    ).toBe(true);
    await expect(restored).toBeEnabled();
    await pressKey(restored, "Space");
    await expect(restored).not.toBeChecked();
    await expect
      .poll(() =>
        readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalResourcesEnabled()),
      )
      .toBe(false);
    expect(readFileSync(join(homeDir, "AGENTS.md"), "utf8")).toBe(PERSONAL_MARKER);
  } finally {
    await launched.close();
  }
});

// A person turns one personal skill off by keyboard; a new crewmate's served
// request lacks it but carries another, and the choice survives a restart.
test("a person turns one personal skill off by keyboard and new crew is no longer offered it", async () => {
  const TURNED_OFF = "personal-local-bolts";
  let launched = await launchApp({
    withMockProvider: true,
    prepareHome: personalResourcesHome(PERSONAL_MARKER, SKILL_NAME, TURNED_OFF),
  });
  const { userDataDir, homeDir } = launched;
  const hidden = () =>
    readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalSkillsHidden());
  try {
    const crewRequests = () =>
      launched.mockProvider
        ?.requestBodies()
        .filter((body) => crewmateToolNames(body).includes("report")) ?? [];
    await pressWindowKey(launched.app, ",", ["meta"]);
    const intelligence = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(intelligence);
    await pressKey(intelligence, "Enter");
    const main = settingRow(launched.page, "personal-resources").getByRole("switch", {
      name: PERSONAL_RESOURCES_WORDS.title,
    });
    await expect(main).toBeEnabled();
    await expect(launched.page.locator("[data-personal-skills]")).toHaveCount(0);
    await focusOn(main);
    await pressKey(main, "Space");
    await expect(main).toBeChecked();
    const bolts = launched.page.locator(`[data-personal-skill="${TURNED_OFF}"]`);
    const rivets = launched.page.locator(`[data-personal-skill="${SKILL_NAME}"]`);
    await expect(bolts).toHaveAttribute("data-offered", "true");
    await pressKey(main, "Tab");
    await expect(bolts).toBeFocused();
    await pressKey(bolts, "ArrowDown");
    await expect(rivets).toBeFocused();
    await pressKey(rivets, "ArrowUp");
    await expect(bolts).toBeFocused();
    await pressKey(bolts, "Space");
    await expect(bolts).toHaveAttribute("data-offered", "false");
    await expect.poll(hidden).toEqual([TURNED_OFF]);
    await focusOn(main);
    await pressKey(main, "Space");
    await expect(main).not.toBeChecked();
    await expect(launched.page.locator("[data-personal-skills]")).toHaveCount(0);
    await pressKey(main, "Space");
    await expect(main).toBeChecked();
    await pressWindowKey(launched.app, "Escape");
    const field = promptInput(launched.page);
    await field.fill(`${SPAWN_PROMPT_MARKER} Skill switch example`);
    await pressKey(field, "Enter");
    await expect
      .poll(
        () =>
          crewRequests().some(
            (body) => body.includes(PERSONAL_MARKER) && body.includes(SKILL_NAME),
          ),
        CREW_START_WAIT,
      )
      .toBe(true);
    expect(crewRequests().every((body) => !body.includes(TURNED_OFF))).toBe(true);
    await launched.close();
    launched = await launchApp({ userDataDir, homeDir, withMockProvider: true });
    await pressWindowKey(launched.app, ",", ["meta"]);
    const reopened = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(reopened);
    await pressKey(reopened, "Enter");
    await expect(launched.page.locator(`[data-personal-skill="${TURNED_OFF}"]`)).toHaveAttribute(
      "data-offered",
      "false",
    );
    await expect(launched.page.locator(`[data-personal-skill="${SKILL_NAME}"]`)).toHaveAttribute(
      "data-offered",
      "true",
    );
    expect(hidden()).toEqual([TURNED_OFF]);
  } finally {
    await launched.close();
  }
});

// The organization's policy applies without reopening Settings (docs/managed-policy.md).
// Lifting a lock reveals the saved choices, not changes that were refused under it.
test("an open skill list follows both administrator locks and restores the saved choices", async () => {
  const policyDir = scratchDir("infinitary-skill-policy-");
  const policyFile = join(policyDir, "managed-policy.json");
  const installed = { name: "meeting-notes", marketplace: "claude-plugins-official" };
  const plugin = { name: installed.name, plugin: `${installed.name}@${installed.marketplace}` };
  const pluginKey = `${plugin.plugin}/${plugin.name}`;
  const { app, page, close } = await launchApp({
    env: { INFINITARY_MANAGED_POLICY_DIR: policyDir },
    withMockProvider: true,
    prepareHome: personalResourcesWithPluginHome(PERSONAL_MARKER, SKILL_NAME, installed),
  });
  try {
    await page.evaluate(() => window.infinitary.settings.setPersonalResources(true));
    await page.evaluate((skill) => window.infinitary.settings.setPersonalSkill(skill), {
      ...plugin,
      offered: false,
    });
    await pressWindowKey(app, ",", ["meta"]);
    const intelligence = page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(intelligence);
    await pressKey(intelligence, "Enter");
    const list = page.locator("[data-personal-skills]");
    const folderRow = list.locator(`[data-personal-skill="${SKILL_NAME}"]`);
    const pluginRow = list.locator(`[data-personal-skill="${pluginKey}"]`);
    const read = () => page.evaluate(() => window.infinitary.settings.getPersonalSkills());
    await expect(folderRow).toHaveAttribute("data-offered", "true");
    await expect(pluginRow).toHaveAttribute("data-offered", "false");

    await test.step("the plugin lock hides only plugin rows and refuses changes to them", async () => {
      writeFileSync(policyFile, JSON.stringify({ disableClaudePluginSkills: true }));
      await expect.poll(read).toEqual([{ name: SKILL_NAME, offered: true }]);
      await expect(pluginRow).toHaveCount(0);
      await expect(folderRow).toHaveAttribute("data-offered", "true");
      await expect(
        page.evaluate((skill) => window.infinitary.settings.setPersonalSkill(skill), {
          ...plugin,
          offered: true,
        }),
      ).rejects.toThrow();
      await expect(
        page.evaluate((skill) => window.infinitary.settings.setPersonalSkill(skill), {
          name: pluginKey,
          offered: true,
        }),
      ).rejects.toThrow();
      rmSync(policyFile);
      await expect(pluginRow).toHaveAttribute("data-offered", "false");
    });

    await test.step("the personal resources lock hides the entire list and refuses folder changes", async () => {
      writeFileSync(policyFile, JSON.stringify({ disablePersonalResources: true }));
      await expect(list).toHaveCount(0);
      expect(await read()).toEqual([]);
      await expect(
        page.evaluate((skill) => window.infinitary.settings.setPersonalSkill(skill), {
          name: SKILL_NAME,
          offered: false,
        }),
      ).rejects.toThrow();
      rmSync(policyFile);
      await expect(folderRow).toHaveAttribute("data-offered", "true");
      await expect(pluginRow).toHaveAttribute("data-offered", "false");
    });
  } finally {
    await close();
  }
});
