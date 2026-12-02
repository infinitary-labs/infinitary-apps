import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { PERSONAL_RESOURCES_WORDS } from "../../src/renderer/src/settings/subscriptionsWords";
import { personalResourcesHome } from "./homeFixtures";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { requestToolNames } from "./providerRequest";
import { readSavedData } from "./savedData";
import { assertReadableSettingsFeedback, REFUSAL, refuseNext, settingRow } from "./settings";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

const PERSONAL_MARKER = "Personal local tone marker: use short sentences.";
const SKILL_NAME = "personal-local-rivets";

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
        .filter((body) => requestToolNames(body).includes("report")) ?? [];
    const send = async (title: string) => {
      const field = promptInput(launched.page);
      await field.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
      await pressKey(field, "Enter");
    };
    await send("Isolated crew example");
    await expect.poll(() => crewRequests().length).toBeGreaterThan(0);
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
    expect(
      readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalResourcesEnabled()),
    ).toBe(true);
    await pressWindowKey(launched.app, "Escape");
    await send("Personal crew example");
    await expect
      .poll(() =>
        crewRequests().some((body) => body.includes(PERSONAL_MARKER) && body.includes(SKILL_NAME)),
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
    const restored = settingRow(launched.page, "personal-resources").getByRole("switch");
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
    expect(
      readSavedData(userDataDir, (db) => new SettingsStore(db).getPersonalResourcesEnabled()),
    ).toBe(false);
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
        .filter((body) => requestToolNames(body).includes("report")) ?? [];
    await pressWindowKey(launched.app, ",", ["meta"]);
    const intelligence = launched.page.locator('[role="tab"][id$="-tab-subscriptions"]');
    await focusOn(intelligence);
    await pressKey(intelligence, "Enter");
    const main = settingRow(launched.page, "personal-resources").getByRole("switch");
    await focusOn(main);
    await pressKey(main, "Space");
    await expect(main).toBeChecked();
    const bolts = launched.page.locator(`[data-personal-skill="${TURNED_OFF}"]`);
    await expect(bolts).toHaveAttribute("data-offered", "true");
    await focusOn(bolts);
    await pressKey(bolts, "Space");
    await expect(bolts).toHaveAttribute("data-offered", "false");
    expect(hidden()).toEqual([TURNED_OFF]);
    await pressWindowKey(launched.app, "Escape");
    const field = promptInput(launched.page);
    await field.fill(`${SPAWN_PROMPT_MARKER} Skill switch example`);
    await pressKey(field, "Enter");
    await expect
      .poll(() =>
        crewRequests().some((body) => body.includes(PERSONAL_MARKER) && body.includes(SKILL_NAME)),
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
