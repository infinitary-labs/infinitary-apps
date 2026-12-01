import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { commandSearch, pressWindowKey } from "./windowKeys";

test("settings search opens and focuses a row without changing its setting", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  const search = commandSearch(page);
  try {
    const before = await page.evaluate(async () => ({
      summary: await window.infinitary.settings.getSummaryPoint(),
      appearance: await window.infinitary.settings.getAppearance(),
      limit: (await window.infinitary.settings.getCostLimit()).limit,
    }));
    const examples = [
      {
        query: "summarize",
        section: "subscriptions",
        id: "summary-point",
        label: `${m.panelSettingsIntelligence()}: ${m.settingsSummaryPointTitle()}`,
      },
      {
        query: "theme",
        section: "appearance",
        id: "theme",
        label: `${m.panelSettingsAppearance()}: ${m.settingsAppearanceTheme()}`,
      },
      {
        query: "spending limit",
        section: "subscriptions",
        id: "cost-limit",
        label: `${m.panelSettingsIntelligence()}: ${m.settingsCostLimitTitle()}`,
      },
    ];
    for (const example of examples) {
      for (const method of ["keyboard", "pointer"]) {
        const general = page.locator('[role="tab"][id$="-tab-general"]');
        if (await general.isVisible()) await general.click();
        const destination = page.locator(
          `[data-settings-section="${example.section}"] [data-setting="${example.id}"]`,
        );
        expect(
          await page.evaluate(
            ({ section, id }) =>
              document.activeElement?.matches(
                `[data-settings-section="${CSS.escape(section)}"] [data-setting="${CSS.escape(id)}"]`,
              ) ?? false,
            example,
          ),
        ).toBe(false);
        await pressWindowKey(app, "k", ["meta"]);
        await expect(search.field).toBeFocused();
        await search.field.fill(example.query);
        const id = `setting:${example.section}/${example.id}`;
        const result = search.row(id);
        await expect(result).toBeVisible();
        await expect(result).toHaveAttribute("aria-label", example.label);
        if (method === "pointer") {
          await result.click();
        } else {
          const ids = await search.rows.evaluateAll((rows) =>
            rows.map((row) => row.getAttribute("data-command")),
          );
          const index = ids.indexOf(id);
          expect(index).toBeGreaterThanOrEqual(0);
          for (let step = 0; step < index; step++) await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Enter");
        }
        await expect(destination).toBeFocused();
        expect(
          await page.evaluate(async () => ({
            summary: await window.infinitary.settings.getSummaryPoint(),
            appearance: await window.infinitary.settings.getAppearance(),
            limit: (await window.infinitary.settings.getCostLimit()).limit,
          })),
        ).toEqual(before);
      }
    }
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill(m.settingsGeneralFirstMateModelAccount());
    const firstMate = search.row("setting:subscriptions/firstmate-model");
    await expect(firstMate).toBeVisible();
    await firstMate.click();
    await expect(
      page.locator('[data-settings-section="subscriptions"] [data-setting="firstmate-model"]'),
    ).toBeFocused();
    await page.evaluate(async () => {
      await window.infinitary.repos.setup({ kind: "init", name: "wallet", key: "WAL" });
      await window.infinitary.repos.setup({ kind: "init", name: "wallet-api", project: "WAL" });
    });
    await page.locator('[role="tab"][id$="-tab-projects"]').click();
    await page.locator('[data-project-group="WAL"]').getByRole("button").click();
    await expect(page.locator("[data-project-back]")).toBeVisible();
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("new projects go in");
    await search.row("setting:projects/projects-folder").click();
    await expect(
      page.locator('[data-settings-section="projects"] [data-setting="projects-folder"]'),
    ).toBeFocused();

    expect(
      await page.evaluate(async () => ({
        summary: await window.infinitary.settings.getSummaryPoint(),
        appearance: await window.infinitary.settings.getAppearance(),
        limit: (await window.infinitary.settings.getCostLimit()).limit,
      })),
    ).toEqual(before);
  } finally {
    await launched.close();
  }
});

test("a late Inbox result keeps the highlighted setting selected (maintainer review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    await page.evaluate(() => window.infinitary.integrations.signIn("inbox"));
    await app.evaluate(({ ipcMain }) => {
      const handler = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers.get("inf:integrations:inbox-present");
      if (!handler) throw new Error("Inbox presence handler is absent");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      (
        globalThis as typeof globalThis & { releaseInboxPresence: () => void }
      ).releaseInboxPresence = release;
      ipcMain.removeHandler("inf:integrations:inbox-present");
      ipcMain.handle("inf:integrations:inbox-present", async (event, ...args) => {
        const answer = await handler(event, ...args);
        await gate;
        return answer;
      });
    });
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("delete");
    const selected = search.row("setting:integrations/delete-outside-data");
    await expect(selected).toBeVisible();
    const ids = await search.rows.evaluateAll((rows) =>
      rows.map((row) => row.getAttribute("data-command")),
    );
    const index = ids.indexOf("setting:integrations/delete-outside-data");
    expect(index).toBeGreaterThanOrEqual(0);
    for (let step = 0; step < index; step++) await page.keyboard.press("ArrowDown");
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await app.evaluate(() =>
      (
        globalThis as typeof globalThis & { releaseInboxPresence: () => void }
      ).releaseInboxPresence(),
    );
    await expect(search.row("setting:integrations/delete-inbox-notes")).toBeVisible();
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(
      page.locator('[data-settings-section="integrations"] [data-setting="delete-outside-data"]'),
    ).toBeFocused();
  } finally {
    await launched.close();
  }
});

test("a window key cancels delayed setting focus (maintainer review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("usage reporting");
    const result = search.row("setting:subscriptions/usage-connection");
    await expect(result).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      const channel = "inf:settings:usage-connection:get";
      const handler = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers.get(channel);
      if (!handler) throw new Error("Usage connection handler is absent");
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      (globalThis as typeof globalThis & { releaseUsage: () => void }).releaseUsage = release;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args) => {
        const answer = await handler(event, ...args);
        await gate;
        return answer;
      });
    });
    await result.click();
    const row = page.locator(
      '[data-settings-section="subscriptions"] [data-setting="usage-connection"]',
    );
    await expect(row).toHaveCount(0);
    await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element === document.body)
        throw new Error("No starting focus for F6");
      element.dataset.beforeWindowKey = "";
    });
    await pressWindowKey(app, "F6");
    await expect(page.locator("[data-before-window-key]")).not.toBeFocused();
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element === document.body)
        throw new Error("F6 did not focus a region");
      element.dataset.proofFocus = "";
      return element.tagName;
    });
    expect(focused).not.toBe("");
    await app.evaluate(() =>
      (globalThis as typeof globalThis & { releaseUsage: () => void }).releaseUsage(),
    );
    await expect(row).toBeVisible();
    await expect(page.locator("[data-proof-focus]")).toBeFocused();
    await expect(row).not.toBeFocused();
  } finally {
    await launched.close();
  }
});

test("opening search reads only searchable section gates (maintainer review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    await app.evaluate(({ ipcMain }) => {
      const channels = [
        "inf:secrets:shown",
        "inf:devices:shown",
        "inf:observe:enabled",
        "inf:integrations:list",
        "inf:integrations:inbox-present",
      ];
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers;
      const reads: string[] = [];
      (globalThis as typeof globalThis & { searchReads: string[] }).searchReads = reads;
      for (const channel of channels) {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`Missing handler ${channel}`);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (event, ...args) => {
          reads.push(channel);
          return handler(event, ...args);
        });
      }
    });
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("delete");
    await expect(search.row("setting:integrations/delete-outside-data")).toBeVisible();
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as typeof globalThis & { searchReads: string[] }).searchReads,
        ),
      )
      .toContain("inf:integrations:inbox-present");
    const reads = await app.evaluate(
      () => (globalThis as typeof globalThis & { searchReads: string[] }).searchReads,
    );
    expect(reads).not.toContain("inf:secrets:shown");
    expect(reads).not.toContain("inf:devices:shown");
    expect(reads).not.toContain("inf:observe:enabled");
    expect(reads).not.toContain("inf:integrations:list");
  } finally {
    await launched.close();
  }
});

test("search follows Inbox changes while open (maintainer review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    const search = commandSearch(page);
    expect(await page.evaluate(() => window.infinitary.integrations.inboxPresent())).toBe(false);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("inbox notes");
    const result = search.row("setting:integrations/delete-inbox-notes");
    await expect(result).toHaveCount(0);
    await page.evaluate(() => window.infinitary.integrations.signIn("inbox"));
    await expect(result).toBeVisible();
    await page.evaluate(() => window.infinitary.integrations.remove("inbox"));
    await expect(result).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

test("search omits usage reporting when its row cannot read the home (maintainer review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    await app.evaluate(({ ipcMain }) => {
      const channel = "inf:settings:usage-connection:get";
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => {
        (globalThis as typeof globalThis & { usageReadFailed: boolean }).usageReadFailed = true;
        throw new Error("This home cannot read usage reporting");
      });
    });
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("usage reporting");
    await expect
      .poll(() =>
        app.evaluate(
          () => (globalThis as typeof globalThis & { usageReadFailed?: boolean }).usageReadFailed,
        ),
      )
      .toBe(true);
    await expect(search.row("setting:subscriptions/usage-connection")).toHaveCount(0);
    await search.field.fill("theme");
    await expect(search.row("setting:appearance/theme")).toBeVisible();
  } finally {
    await launched.close();
  }
});

test("a paired home's fixed update words exclude its computer name (approved search scope)", async () => {
  test.setTimeout(180_000);
  const home = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "Harbor Workstation" },
  });
  let view: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    view = await launchApp({
      withMockProvider: true,
      env: { INFINITARY_DEVICE_NAME: "Field Workstation" },
    });
    await view.page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 30_000 },
    );
    await expect(view.page.locator("[data-remote-control]")).toContainText("Harbor Workstation");
    const search = commandSearch(view.page);
    await pressWindowKey(view.app, "k", ["meta"]);
    await search.field.fill("Infinitary on");
    const result = search.row("setting:general/home-update");
    await expect(result).toBeVisible();
    await search.field.fill("Harbor Workstation");
    await expect(result).toHaveCount(0);
  } finally {
    if (view) await view.close();
    await home.close();
  }
});

test("search refreshes availability when its paired home returns (independent review)", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("settings-search-reconnect-");
  const env = { INFINITARY_DEVICE_NAME: "Home Workstation" };
  let home: Awaited<ReturnType<typeof launchApp>> | undefined = await launchApp({
    userDataDir,
    withMockProvider: true,
    env,
  });
  let view: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    view = await launchApp({
      withMockProvider: true,
      env: { INFINITARY_DEVICE_NAME: "View Workstation" },
    });
    await view.page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
      { timeout: 30_000 },
    );
    await home.close();
    home = undefined;
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-freshness",
      "out-of-reach",
    );
    const search = commandSearch(view.page);
    await pressWindowKey(view.app, "k", ["meta"]);
    await search.field.fill("usage reporting");
    const result = search.row("setting:subscriptions/usage-connection");
    await expect(result).toHaveCount(0);
    home = await launchApp({ userDataDir, withMockProvider: true, env });
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
    );
    await expect(result).toBeVisible();
  } finally {
    if (view) await view.close();
    if (home) await home.close();
  }
});

test("a failed refresh removes only the unavailable setting (independent review)", async () => {
  const launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  try {
    await page.evaluate(() => window.infinitary.integrations.signIn("inbox"));
    const search = commandSearch(page);
    await pressWindowKey(app, "k", ["meta"]);
    await search.field.fill("inbox notes");
    const inbox = search.row("setting:integrations/delete-inbox-notes");
    await expect(inbox).toBeVisible();
    await search.field.fill("usage reporting");
    const usage = search.row("setting:subscriptions/usage-connection");
    await expect(usage).toBeVisible();
    const mac = await page.evaluate(() => window.infinitary.devices.thisMac());
    if (mac.role !== "home") throw new Error("Expected the local home");
    await app.evaluate(({ ipcMain, BrowserWindow }, thisMac) => {
      ipcMain.removeHandler("inf:integrations:inbox-present");
      ipcMain.handle("inf:integrations:inbox-present", () => {
        return new Promise<boolean>((resolve) => {
          (globalThis as typeof globalThis & { releaseInbox?: () => void }).releaseInbox = () =>
            resolve(true);
        });
      });
      ipcMain.removeHandler("inf:settings:usage-connection:get");
      ipcMain.handle("inf:settings:usage-connection:get", () => {
        throw new Error("Usage reporting is unavailable");
      });
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send("inf:devices:this-mac", {
          ...thisMac,
          caughtUp: (thisMac.caughtUp ?? 0) + 1,
        });
      }
    }, mac);
    await expect
      .poll(() =>
        app.evaluate(() =>
          Boolean((globalThis as typeof globalThis & { releaseInbox?: () => void }).releaseInbox),
        ),
      )
      .toBe(true);
    await expect(usage).toHaveCount(0);
    await search.field.fill("inbox notes");
    await expect(inbox).toBeVisible();
  } finally {
    await app.evaluate(() => {
      (globalThis as typeof globalThis & { releaseInbox?: () => void }).releaseInbox?.();
    });
    await launched.close();
  }
});
