import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { chromiumTempEnv } from "../../../../tests/helpers/browserChromiumTemp";
import {
  chrome,
  engines,
  local,
  NO_CLIPBOARD,
  opening,
  press,
  serveChromeEngineSite,
  targetNamed,
  textOf,
  until,
} from "../../../../tests/helpers/chromeEngineSite";
import { jpegSize } from "../../../../tests/helpers/jpegSize";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { createChromeEngine } from "./chromeEngine";

/**
 * A task browser's Chrome on a screen drawn at twice the points
 * (docs/task-browser.md, "Installed browser engines"). Issue 2289's own
 * ask: on a 150% or 200% screen a frame from another site keeps the size of
 * its box, a click and the wheel reach it, and a picture of an ordinary
 * page keeps its size. Chrome lays a frame that runs in its own process out
 * at the screen's real scale, which the page-wide override cannot change,
 * so a page pinned to one pixel per point reads such a frame at twice its
 * width and a click lands on the page behind it.
 */

// Each case starts its own Chrome (docs/test-cohorts/chrome-scale-probe.md budget).
vi.setConfig({ testTimeout: 20_000 });

serveChromeEngineSite();

/** A Chrome that thinks its screen draws `scale` pixels to the point, as a 200% (Retina) or 150% screen does; a shell script cannot start on Windows. */
function scaledChrome(scale: number): string {
  const path = join(scratchDir("chrome-scaled-"), "chrome");
  writeFileSync(path, `#!/bin/sh\nexec "${chrome}" "$@" --force-device-scale-factor=${scale}\n`);
  chmodSync(path, 0o755);
  return path;
}

// Chrome on Windows starts no shell script.
const scaledScreens = chrome && process.platform !== "win32" ? describe : describe.skip;

scaledScreens.each([2, 1.5, 1])(
  "a page in Google Chrome on a screen drawn at %s pixels to the point",
  (scale) => {
    const scaled = chrome ? scaledChrome(scale) : undefined;

    const opened = async (path: string, platform: NodeJS.Platform = process.platform) => {
      const { open } = await opening();
      const dir = scratchDir("chrome-scaled-engine-");
      const running = createChromeEngine({
        executable: () => scaled,
        platform,
        profileDir: join(dir, "profile"),
        downloadsDir: join(dir, "downloads"),
        env: chromiumTempEnv,
        clipboard: NO_CLIPBOARD,
        log: () => undefined,
      });
      engines.push(running);
      const page = await running.open(open);
      await page.load(local(path));
      return page;
    };

    it("gives a frame from another site, in a rounded pop-up, the size of its box", async () => {
      const page = await opened("/scaled-top");
      expect(await until(() => textOf(page, "frame is"))).toBe("frame is 360 wide");
      page.close();
    });

    it("lets a click and the wheel reach a frame from another site", async () => {
      const page = await opened("/scaled-top");
      await until(() => textOf(page, "frame is"));
      await press(page, "Frame button");
      expect(await until(() => textOf(page, "Frame button pressed"))).toBeDefined();
      await page.input({ kind: "wheel", x: 640, y: 200, deltaX: 0, deltaY: 200, modifiers: 0 });
      expect(await until(() => textOf(page, "frame scrolled"))).toBe("frame scrolled 200");
      page.close();
    });

    it("keeps the size of every picture of an ordinary page", async () => {
      const page = await opened("/long");
      const frames: string[] = [];
      const stop = page.watch((frame) => {
        const drawn = jpegSize(Buffer.from(frame.data, "base64"));
        frames.push(`${frame.width}x${frame.height} drawn ${drawn?.width}x${drawn?.height}`);
      });
      await until(() => frames.length > 0 || undefined);
      stop();
      expect(frames[0]).toBe("1280x800 drawn 1280x800");
      expect(await page.capture({ fullPage: false })).toMatchObject({ width: 1280, height: 800 });
      expect(await page.capture({ fullPage: true })).toMatchObject({ width: 1280, height: 8000 });
      expect(
        await page.capture({ fullPage: false, target: await targetNamed(page, "Green") }),
      ).toMatchObject({ width: 300, height: 120 });
      page.close();
    });

    // Windows and Linux take every picture from the page's stream, which Chrome sizes itself.
    // The app's engine is told it runs on Windows, though it is on a Mac, only to choose that path.
    it.runIf(process.platform === "darwin")(
      "keeps the size of a crewmate's picture taken from the picture stream",
      async () => {
        const page = await opened("/long", "win32");
        expect(await page.capture({ fullPage: false })).toMatchObject({
          width: 1280,
          height: 800,
        });
        expect(await page.capture({ fullPage: true })).toMatchObject({
          width: 1280,
          height: 8000,
        });
        page.close();
      },
    );
  },
);
