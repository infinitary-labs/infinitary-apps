import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { fileSizeWords } from "../../src/shared/attachments";
import { scratchDir } from "../helpers/scratchDirs";
import { shellJobsRunning } from "./browserScript";
import { writeFilesCalls } from "./crewCards";
import { cardBody, panelBody } from "./frames";
import { launchApp } from "./launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedPersonalWorkspace } from "./personalFixtures";
import { promptInput } from "./prompt";
import { calledTool } from "./providerRequest";
import { pressKey } from "./windowKeys";

const PANEL = "recent-files";
const PROMPT = "hand me the boiler service report";
const TITLE = "The boiler service report is ready";
const FILE = "boiler-service-report.pdf";
const report = readFileSync(resolve("tests/fixtures/pdf/boiler-service-report.pdf"));
const reportScenario: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(PROMPT)) return undefined;
    if (!calledTool(body, "bash"))
      return { calls: writeFilesCalls([{ path: `shots/${FILE}`, bytes: report }]) };
    if (shellJobsRunning(body)) return { text: "The report is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: { title: TITLE, body: "<p>The report is ready.</p>", files: [`shots/${FILE}`] },
          },
        ],
      };
    return undefined;
  };

const ARCHIVE = "measurement.zip";
const archive = readFileSync(resolve("tests/fixtures/forge/measurement.zip"));
const archiveScenario: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes("hand me the measurement archive"))
      return undefined;
    if (!calledTool(body, "bash"))
      return { calls: writeFilesCalls([{ path: `shots/${ARCHIVE}`, bytes: archive }]) };
    if (shellJobsRunning(body)) return { text: "The archive is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: "The measurement archive is ready",
              body: "<p>The archive is ready.</p>",
              files: [`shots/${ARCHIVE}`],
            },
          },
        ],
      };
    return undefined;
  };

// The captain chose a Save-only viewer for files the app cannot display.
test("opens an offered archive without saving until the viewer's Save press", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-archive-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [archiveScenario],
    withMockProvider: true,
  });
  try {
    const { page, app, homeDir } = launched;
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} hand me the measurement archive`);
    await input.press("Enter");
    await expect(cardBody(page, "The measurement archive is ready").locator("body")).toBeVisible();
    const button = body.getByRole("button", { name: new RegExp(ARCHIVE) });
    await expect(button).toBeVisible();
    await expect(body.locator("[data-fixture-auto]")).toHaveText("refused");
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    expect(downloads.startsWith(homeDir)).toBe(true);
    const saved = join(downloads, ARCHIVE);
    expect(existsSync(saved)).toBe(false);
    await pressKey(button, "Enter");
    const viewer = page.locator("[data-file-viewer]");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("[data-file-viewer-name]")).toHaveText(ARCHIVE);
    await expect(viewer.locator("[data-file-viewer-meta]")).toHaveText(
      fileSizeWords(archive.length),
    );
    await expect(viewer.locator("[data-file-view-frame]")).toHaveCount(0);
    expect(existsSync(saved)).toBe(false);
    await pressKey(viewer.locator("[data-file-viewer-save]"), "Enter");
    await expect.poll(() => existsSync(saved)).toBe(true);
    expect(readFileSync(saved)).toEqual(archive);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

// The captain asked for a personal panel to open offered task attachments on a press.
test("a personal panel opens an offered task report without receiving its private file data", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-task-attachments-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [reportScenario],
    withMockProvider: true,
  });
  try {
    const { page } = launched;
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${PROMPT}`);
    await input.press("Enter");
    await expect(cardBody(page, TITLE).locator("body")).toBeVisible();
    const button = body.getByRole("button", { name: new RegExp(FILE) });
    await expect(button).toBeVisible();
    const exposed = await body.locator("[data-fixture-feed]").textContent();
    expect(exposed).not.toContain(createHash("sha256").update(report).digest("hex"));
    expect(exposed).not.toContain(userDataDir);
    expect(exposed).not.toContain('"path"');
    expect(exposed).not.toContain('"data"');
    await expect(body.locator("[data-fixture-auto]")).toHaveText("refused");
    await expect(page.locator("[data-file-viewer]")).toHaveCount(0);
    await pressKey(button, "Enter");
    const viewer = page.locator("[data-file-viewer]");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("[data-file-viewer-name]")).toHaveText(FILE);
    await expect(viewer.locator("[data-file-viewer-meta]")).toContainText("1 / 3 · ");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
