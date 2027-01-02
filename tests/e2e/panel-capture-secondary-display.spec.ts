import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { MOCK_PANEL_ID, MOCK_PANEL_REPORT, MOCK_PANEL_TITLE } from "./crewScripts";
import { launchApp } from "./launch";
import { mockModelsJson } from "./mockModels";
import { type MockProviderServer, startMockProvider } from "./mockProvider";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { PERSONAL_PANEL_PROMPT_MARKER, personalPanels } from "./scenarios/personalPanels";

/**
 * A crewmate photographs a panel docked on the rail while the app's window
 * lies mostly on one display and its top-left sits on another display, as on
 * a laptop beside an external monitor at negative coordinates. The hidden
 * copy must be placed on the display under the window and draw at that
 * display's scale factor: the docked picture's pixels are compared with the
 * panel's CSS box times that display's scale. Keeping the top-left on the
 * other display makes the old placement at the window's position fail the
 * journey. On a computer with one display the window fills that display, so
 * the journey still checks the capture at the scale of the display under the
 * window.
 */

test.afterEach(endCommands);

type Rect = { x: number; y: number; width: number; height: number };
type DisplayInfo = { bounds: Rect; scaleFactor: number; primary: boolean };

function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/**
 * The display the window will sit mostly on and the bounds to move it to.
 * With two displays the window's top-left goes on another display, where a
 * panel-sized copy still fits, so placing the hidden copy at the top-left
 * would draw at the wrong display's scale.
 */
function windowPlacement(displays: DisplayInfo[]): { target: DisplayInfo; bounds: Rect } {
  const primary = displays.find((display) => display.primary) ?? displays[0];
  if (!primary) throw new Error("the app reported no display");
  if (displays.length < 2) return { target: primary, bounds: primary.bounds };
  const width = Math.min(1200, primary.bounds.width);
  const height = Math.min(700, primary.bounds.height);
  for (const target of displays) {
    for (const other of displays) {
      if (target === other || other.bounds.width <= 400 || other.bounds.height <= 300) continue;
      const x = clamp(target.bounds.x, other.bounds.x, other.bounds.x + other.bounds.width - 400);
      const y = clamp(target.bounds.y, other.bounds.y, other.bounds.y + other.bounds.height - 300);
      const bounds = {
        x,
        y,
        width: Math.min(width, target.bounds.width),
        height: Math.min(height, target.bounds.height),
      };
      const matched = displays.reduce((best, display) =>
        overlap(bounds, display.bounds) > overlap(bounds, best.bounds) ? display : best,
      );
      if (matched !== target) continue;
      const copy = { x, y, width: 360, height: 120 };
      if (
        copy.x < other.bounds.x ||
        copy.y < other.bounds.y ||
        copy.x + copy.width > other.bounds.x + other.bounds.width ||
        copy.y + copy.height > other.bounds.y + other.bounds.height
      ) {
        continue;
      }
      return { target, bounds };
    }
  }
  return { target: primary, bounds: primary.bounds };
}

/** The crewmate's `capture_panel` answers, in order, from its newest request that carries them. */
function captureAnswers(provider: MockProviderServer): string[] {
  let answers: string[] = [];
  for (const body of provider.requestBodies()) {
    const read = providerMessages(body)
      .filter((message) => message.role === "tool")
      .map((message) => message.text)
      .filter(
        (text) =>
          text.startsWith(`Captured "${MOCK_PANEL_ID}"`) ||
          text.startsWith(`Could not capture "${MOCK_PANEL_ID}"`),
      );
    if (read.length > answers.length) answers = read;
  }
  return answers;
}

/** A PNG file's width and height, from its header chunk. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test("beside a command, capture photographs a panel at the scale of the display under the window", async () => {
  test.setTimeout(300_000);
  const provider = await startMockProvider({ scenarios: [personalPanels] });
  try {
    const userDataDir = scratchDir("infinitary-capture-display-");
    seedMockModelCatalog(userDataDir, mockModelsJson(provider.port));
    const ran = run(await runEnv(userDataDir));
    await ran.started();
    const opened = await launchApp({ userDataDir });
    try {
      const { page } = opened;
      const displays = await opened.app.evaluate(({ screen }) =>
        screen.getAllDisplays().map((display) => ({
          bounds: display.bounds,
          scaleFactor: display.scaleFactor,
          primary: display.id === screen.getPrimaryDisplay().id,
        })),
      );
      const { target, bounds } = windowPlacement(displays);
      const moved = await opened.app.evaluate(({ BrowserWindow, screen }, bounds) => {
        const win = BrowserWindow.getAllWindows().find(
          (candidate) =>
            !candidate.isDestroyed() &&
            candidate.getBounds().width >= 400 &&
            candidate.getBounds().height >= 300,
        );
        if (!win) return null;
        win.setBounds(bounds);
        const display = screen.getDisplayMatching(win.getBounds());
        return { bounds: display.bounds, scaleFactor: display.scaleFactor };
      }, bounds);
      if (!moved) throw new Error("the app's main window was not found");
      expect(moved.bounds).toEqual(target.bounds);
      expect(moved.scaleFactor).toBe(target.scaleFactor);

      const input = promptInput(page);
      await input.click();
      await input.fill(`${PERSONAL_PANEL_PROMPT_MARKER} ${MOCK_PANEL_TITLE}`);
      await input.press("Enter");
      // The crew script captures its draft, places it, captures it again, then reports.
      await expect
        .poll(() => provider.requestBodies().some((body) => body.includes(MOCK_PANEL_REPORT)), {
          timeout: 180_000,
        })
        .toBe(true);
      await expect(
        page.locator(`[data-rail="left"] [data-side-panel="${MOCK_PANEL_ID}"]`),
      ).toBeVisible({ timeout: 30_000 });
      const box = await page
        .locator(`[data-rail="left"] [data-side-panel="${MOCK_PANEL_ID}"]`)
        .evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { width: rect.width, height: rect.height };
        });

      const answers = captureAnswers(provider);
      expect(answers, answers.join("\n\n")).toHaveLength(2);
      expect(answers[0]).toContain("drawn out of sight");
      expect(answers[1]).toContain("docked on the captain's rail");

      const crewmates = join(userDataDir, "crewmates");
      const captures = readdirSync(crewmates)
        .map((task) => join(crewmates, task, "captures"))
        .filter((dir) => existsSync(dir));
      expect(captures).toHaveLength(1);
      const scale = target.scaleFactor;
      for (const theme of ["dark", "light"]) {
        const size = pngSize(join(captures[0] as string, `${MOCK_PANEL_ID}-${theme}.png`));
        // biome-ignore lint/plugin/e2e-measured-box: a picture's pixels against the panel's CSS box are the capture contract, not a layout measurement.
        expect(Math.abs(size.width - box.width * scale)).toBeLessThanOrEqual(2);
        // biome-ignore lint/plugin/e2e-measured-box: a picture's pixels against the panel's CSS box are the capture contract, not a layout measurement.
        expect(Math.abs(size.height - box.height * scale)).toBeLessThanOrEqual(2);
      }
    } finally {
      await opened.close();
      ran.child.kill("SIGTERM");
      await ran.exited;
    }
  } finally {
    await provider.close();
  }
});
