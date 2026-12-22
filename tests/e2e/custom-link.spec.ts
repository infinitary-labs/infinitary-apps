// INA-12: Settings links a work computer's custom connection to this computer's and pairs their models.
import { expect, test } from "@playwright/test";
import { startComputerAccounts } from "../../src/core/helper/accounts";
import { joinHome } from "../../src/core/helper/join";
import { startSignIns } from "../../src/core/helper/signIns";
import { deviceSetupTitle } from "../../src/shared/deviceSetup";
import * as m from "../../src/shared/i18n/messages.generated";
import { signInPlace } from "../../src/shared/signIns";
import { fillCustomApi, saveCustomApi } from "./customApi";
import { startCustomApiFixture } from "./customApiFixture";
import { startHelper } from "./helperRun";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { endRunWork, ME, user } from "./runWork";
import { shownCard } from "./stack";

const COMPUTER = "Mac mini";
const HOME_MODEL = "team-shared";
const OTHER_HOME_MODEL = "team-home-only";
const REMOTE_MODEL = "team-work-only";

test.afterEach(endRunWork);

test("a work computer's custom connection links to this computer's connection and pairs different model ids", async () => {
  test.setTimeout(180_000);
  const worker = user();
  const api = await startCustomApiFixture(0, undefined, {
    data: [HOME_MODEL, OTHER_HOME_MODEL, REMOTE_MODEL].map((id) => ({
      id,
      context_length: 131072,
      max_completion_tokens: 16384,
    })),
  });
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
    const joined = await joinHome({
      text: invite.link,
      dataDir: worker.dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: { name: COMPUTER, user: { name: "builder", uid: ME.uid + 1 } },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    const started = startHelper({
      dataDir: worker.dataDir,
      say: () => {},
      signIns: (options) =>
        startSignIns({
          ...options,
          accounts: (accountOptions) =>
            startComputerAccounts({
              ...accountOptions,
              claude: { available: () => false },
              clock: false,
            }),
        }),
    });
    if (!started.ok) throw new Error(started.reason);
    try {
      const setup = deviceSetupTitle(
        signInPlace({ name: COMPUTER, user: "builder", onThisMac: true }),
      );
      await expect(shownCard(page, setup)).toBeVisible({ timeout: 25_000 });
      await page.getByRole("button", { name: "Not now", exact: true }).click();
      await resizeWindow(app, page, { width: 1280, height: 1000 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Intelligence", exact: true }).click();

      // This computer's connection: two models, one shared by exact id and one whose id differs there.
      await page
        .locator('[data-connect-chips="foot"]')
        .first()
        .locator("[data-connect-custom-api]")
        .click();
      await expect(
        page.getByRole("dialog", { name: m.accountsCustomApiAddTitle(), exact: true }),
      ).toBeVisible();
      await fillCustomApi(page, {
        name: "Team Fireworks",
        address: api.baseUrl,
        network: "local",
        key: "sk-synthetic-home-key-000000000000",
        protocol: "openai-completions",
        pick: [OTHER_HOME_MODEL, HOME_MODEL],
      });
      expect(await saveCustomApi(page)).toBe("saved");
      const homeBlock = page.locator("[data-custom-account]").filter({ hasText: "Team Fireworks" });
      await expect(homeBlock).toBeVisible({ timeout: 25_000 });

      // The work computer's connection at the same canonical address and protocol.
      const group = page.locator(`[data-device-sign-ins="${joined.grant.deviceId}"]`);
      const chip = group.locator("[data-connect-custom-api]");
      await expect(chip).toBeEnabled({ timeout: 25_000 });
      await chip.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await fillCustomApi(page, {
        name: "Builder Fireworks",
        address: api.baseUrl,
        network: "local",
        who: "Builder",
        key: "sk-synthetic-work-key-000000000000",
        protocol: "openai-completions",
        pick: [HOME_MODEL, REMOTE_MODEL],
      });
      expect(await saveCustomApi(page)).toBe("saved");
      const remoteBlock = group
        .locator("[data-custom-account]")
        .filter({ hasText: "Builder Fireworks" });
      await expect(remoteBlock).toBeVisible({ timeout: 25_000 });

      // Link with this computer's connection, preselecting the same exact id and pairing the other by hand.
      const linkButton = remoteBlock.getByRole("button", {
        name: m.accountsCustomLinkButton(),
        exact: true,
      });
      await expect(linkButton).toBeVisible({ timeout: 25_000 });
      await linkButton.click();
      const sheet = page.getByRole("dialog", {
        name: m.accountsCustomLinkTitle({ name: "Builder Fireworks" }),
      });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole("radio", { name: /Team Fireworks/ })).toBeChecked();
      const rows = sheet.locator("[data-custom-link-row]");
      await expect(rows.filter({ hasText: OTHER_HOME_MODEL })).toBeVisible();
      await expect(sheet.locator(`[data-custom-link-row="${HOME_MODEL}"] select`)).toHaveValue(
        HOME_MODEL,
      );
      await expect(
        sheet.locator(`[data-custom-link-row="${OTHER_HOME_MODEL}"] select`),
      ).toHaveValue("");
      await expect(
        sheet.locator(`[data-custom-link-row="${OTHER_HOME_MODEL}"] select`),
      ).toBeVisible();
      await sheet
        .locator(`[data-custom-link-row="${HOME_MODEL}"] select`)
        .selectOption(REMOTE_MODEL);
      await regionShot(sheet, test.info().outputPath("custom-link-sheet.png"));
      await sheet.getByRole("button", { name: m.accountsCustomLinkSave(), exact: true }).click();
      await expect(sheet).toBeHidden();

      const link = remoteBlock.locator("[data-custom-link]");
      await expect(link).toHaveAttribute("data-custom-link", "linked", { timeout: 25_000 });
      await expect(link.locator("[data-custom-link-linked]")).toContainText("Team Fireworks");
      await expect(link.locator(`[data-custom-link-pair="${HOME_MODEL}"]`)).toContainText(
        `${HOME_MODEL} ↔ ${REMOTE_MODEL}`,
      );
      await expect(link.locator("[data-custom-link-pair]")).toHaveCount(1);
      await regionShot(remoteBlock, test.info().outputPath("custom-link-linked.png"));
      const pictures = process.env.INFINITARY_CUSTOM_LINK_PICTURES;
      if (pictures) {
        await remoteBlock.evaluate((element) => element.scrollIntoView({ block: "start" }));
        await heroShot(app, page, {
          region: remoteBlock,
          anchors: [link],
          name: "linked-custom-connections",
          dir: pictures,
        });
      }

      // The work computer's own models are untouched; unlinking leaves both connections.
      await link.getByRole("button", { name: m.accountsCustomLinkUnlink(), exact: true }).click();
      await expect(link).toHaveAttribute("data-custom-link", "unlinked", { timeout: 25_000 });
      await expect(remoteBlock).toBeVisible();
      await expect(homeBlock).toBeVisible();
      expect(
        (await page.evaluate(() => window.infinitary.accounts.custom.list()))
          .find((entry) => entry.label === "Team Fireworks")
          ?.models.map((model) => model.id)
          .sort(),
      ).toEqual([HOME_MODEL, OTHER_HOME_MODEL].sort());
    } finally {
      await started.run.stop();
    }
  } finally {
    await launched.close();
    await api.close();
  }
});

test("a work computer's connection at a different address offers no link", async () => {
  test.setTimeout(120_000);
  const worker = user();
  const api = await startCustomApiFixture(0, undefined, {
    data: [HOME_MODEL].map((id) => ({ id, context_length: 131072, max_completion_tokens: 16384 })),
  });
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
    const joined = await joinHome({
      text: invite.link,
      dataDir: worker.dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: { name: COMPUTER, user: { name: "builder", uid: ME.uid + 1 } },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    const started = startHelper({
      dataDir: worker.dataDir,
      say: () => {},
      signIns: (options) =>
        startSignIns({
          ...options,
          accounts: (accountOptions) =>
            startComputerAccounts({
              ...accountOptions,
              claude: { available: () => false },
              clock: false,
            }),
        }),
    });
    if (!started.ok) throw new Error(started.reason);
    try {
      const setup = deviceSetupTitle(
        signInPlace({ name: COMPUTER, user: "builder", onThisMac: true }),
      );
      await expect(shownCard(page, setup)).toBeVisible({ timeout: 25_000 });
      await page.getByRole("button", { name: "Not now", exact: true }).click();
      await resizeWindow(app, page, { width: 1280, height: 1000 });
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Intelligence", exact: true }).click();
      // This computer's connection at the fixture address.
      await page
        .locator('[data-connect-chips="foot"]')
        .first()
        .locator("[data-connect-custom-api]")
        .click();
      await expect(
        page.getByRole("dialog", { name: m.accountsCustomApiAddTitle(), exact: true }),
      ).toBeVisible();
      await fillCustomApi(page, {
        name: "Team Fireworks",
        address: api.baseUrl,
        network: "local",
        key: "sk-synthetic-home-key-000000000000",
        protocol: "openai-completions",
        pick: [HOME_MODEL],
      });
      expect(await saveCustomApi(page)).toBe("saved");
      // The work computer's connection at a different address on the same server.
      const other = api.baseUrl.replace("/operator/path", "/other/path");
      const group = page.locator(`[data-device-sign-ins="${joined.grant.deviceId}"]`);
      const chip = group.locator("[data-connect-custom-api]");
      await expect(chip).toBeEnabled({ timeout: 25_000 });
      await chip.click();
      await fillCustomApi(page, {
        name: "Builder Fireworks",
        address: other,
        network: "local",
        who: "Builder",
        key: "sk-synthetic-work-key-000000000000",
        protocol: "openai-completions",
        models: [{ id: HOME_MODEL, context: 131072, output: 16384 }],
      });
      expect(await saveCustomApi(page)).toBe("saved");
      const remoteBlock = group
        .locator("[data-custom-account]")
        .filter({ hasText: "Builder Fireworks" });
      await expect(remoteBlock).toBeVisible({ timeout: 25_000 });
      const linkButton = remoteBlock.getByRole("button", {
        name: m.accountsCustomLinkButton(),
        exact: true,
      });
      await linkButton.click();
      const sheet = page.getByRole("dialog", {
        name: m.accountsCustomLinkTitle({ name: "Builder Fireworks" }),
      });
      await expect(sheet).toBeVisible();
      await expect(sheet.locator("[data-custom-link-none]")).toContainText(
        m.accountsCustomLinkNone(),
      );
      await expect(sheet.getByRole("radio", { name: /Team Fireworks/ })).toHaveCount(0);
      await sheet.getByRole("button", { name: m.accountsCustomLinkCancel(), exact: true }).click();
    } finally {
      await started.run.stop();
    }
  } finally {
    await launched.close();
    await api.close();
  }
});
