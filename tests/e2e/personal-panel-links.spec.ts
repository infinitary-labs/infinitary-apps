import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { frameGesturesDecided, panelBody } from "./frames";
import { launchApp } from "./launch";
import { pressPointer, resizeWindow } from "./layout";
import { readInMain } from "./mainProcess";
import { panelHeaderButton, shownPanelCardBody } from "./panelCards";
import { seedPersonalWorkspace } from "./personalFixtures";
import { promptInput } from "./prompt";
import { pressKey } from "./windowKeys";

const PANEL = "workflow-runs";
const RUNS = "https://github.com/fixture-owner/fixture-project/actions/runs";
const RAIL_RUN = `${RUNS}/1001`;
const CARD_RUN = `${RUNS}/1007`;
const FIXTURE = join(process.cwd(), "tests", "fixtures", "personal-panel-links", PANEL);

// Personal panel link handoff (docs/ui-plugins.md, “A frame's links”).
test("a personal panel forwards each safe run link once and requires frame focus and activation", async () => {
  const userDataDir = scratchDir("infinitary-panel-links-");
  seedPersonalWorkspace(userDataDir, FIXTURE, PANEL);
  const launched = await launchApp({ userDataDir, withMockProvider: true, gpuBenchmarking: true });
  const { app, page } = launched;
  try {
    await app.evaluate(({ shell }) => {
      const urls: string[] = [];
      (globalThis as { panelOpened?: string[] }).panelOpened = urls;
      shell.openExternal = async (href: string) => {
        urls.push(href);
      };
    });
    const opened = () =>
      readInMain(() => app.evaluate(() => (globalThis as { panelOpened?: string[] }).panelOpened));
    await resizeWindow(app, page, { width: 1440, height: 940 });
    const rail = panelBody(page, PANEL);
    const build = rail.getByRole("link", { name: "Build", exact: true });

    await test.step("a script-only click from the rail while the message box holds focus opens nothing", async () => {
      const message = promptInput(page);
      await message.click();
      await build.evaluate((link) => (link as HTMLAnchorElement).click());
      await frameGesturesDecided(page);
      await expect(message).toBeFocused();
      expect(await opened()).toEqual([]);
    });

    await test.step("Enter on a public HTTP run link opens nothing", async () => {
      await pressKey(rail.getByRole("link", { name: "Lint (unencrypted)" }), "Enter");
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([]);
    });

    await test.step("Enter on Build sends its exact URL once", async () => {
      await pressKey(build, "Enter");
      await expect.poll(opened).toEqual([RAIL_RUN]);
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([RAIL_RUN]);
    });

    await test.step("a script-only click in the still-focused rail opens nothing after activation expires", async () => {
      const decision = page.waitForEvent("console", {
        predicate: (message) =>
          message.text().startsWith(`[infinitary] link ${RAIL_RUN}: `) &&
          !message.text().endsWith("heard from its frame"),
      });
      const focusedWithoutActivation = await build.evaluate(
        (link) =>
          new Promise<boolean>((resolve) => {
            // Evaluation itself counts as a gesture, so let Chromium expire it before dispatch.
            const clickAfterExpiry = () => {
              if (navigator.userActivation.isActive) {
                requestAnimationFrame(clickAfterExpiry);
                return;
              }
              const focused = document.hasFocus() && document.activeElement === link;
              (link as HTMLAnchorElement).click();
              resolve(focused);
            };
            requestAnimationFrame(clickAfterExpiry);
          }),
      );
      expect(focusedWithoutActivation).toBe(true);
      const outcome = await decision;
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([RAIL_RUN]);
      expect(outcome.text()).toContain("not opened, the window had no user gesture");
    });

    await test.step("a pointer press on Publish on the shown card sends only its URL", async () => {
      await panelHeaderButton(page, PANEL, "runs").click();
      const publish = shownPanelCardBody(page, PANEL, "runs").getByRole("link", {
        name: "Publish",
      });
      await expect(publish).toBeVisible();
      await pressPointer(page, publish);
      await expect.poll(opened).toEqual([RAIL_RUN, CARD_RUN]);
      await frameGesturesDecided(page);
      expect(await opened()).toEqual([RAIL_RUN, CARD_RUN]);
    });
  } finally {
    await launched.close();
  }
});
