import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { frameGesturesDecided, panelBody } from "./frames";
import { launchApp } from "./launch";
import { pressPointer, resizeWindow } from "./layout";
import { readInMain } from "./mainProcess";
import { panelHeaderButton, shownPanelCardBody } from "./panelCards";
import { promptInput } from "./prompt";
import { pressKey } from "./windowKeys";

const PANEL = "workflow-runs";
const RUNS = "https://github.com/fixture-owner/fixture-project/actions/runs";
const RAIL_RUN = `${RUNS}/1001`;
const CARD_RUN = `${RUNS}/1007`;
const REFUSED_RUN = "http://github.com/fixture-owner/fixture-project/actions/runs/1002";

function workflowPanel(userDataDir: string): void {
  const dir = join(userDataDir, "fleet", "personal", PANEL);
  mkdirSync(join(dir, "cards"), { recursive: true });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      api: 2,
      title: "Workflow runs",
      placement: { x: "right", y: "top" },
      cards: { runs: { view: "runs", title: "All workflow runs" } },
      header: [{ id: "runs", icon: "list", label: "View all runs", emits: "runs" }],
    }),
  );
  writeFileSync(
    join(dir, "panel.tsx"),
    `export default function Panel() {
    return <div>
      <a href="${RAIL_RUN}">Build</a>
      <a href="${REFUSED_RUN}">Lint (unencrypted)</a>
    </div>;
  }`,
  );
  writeFileSync(
    join(dir, "cards", "runs.tsx"),
    `export default function Runs() {
    return <a href="${CARD_RUN}">Publish</a>;
  }`,
  );
}

// Personal panel link handoff (docs/ui-plugins.md, “A frame's links”).
test("a personal panel forwards each safe run link once, and checks the URL and frame focus", async () => {
  const userDataDir = scratchDir("infinitary-panel-links-");
  workflowPanel(userDataDir);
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
