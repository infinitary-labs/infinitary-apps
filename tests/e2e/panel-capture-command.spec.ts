import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mountLine } from "../../src/core/personal/panelMounts";
import { renderCaptureText } from "../../src/core/pi/panelTools";
import { APP_GIT_IDENTITY } from "../../src/core/workspace/git";
import { scratchDir } from "../helpers/scratchDirs";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { mockModelsJson } from "./mockModels";
import { startMockProvider } from "./mockProvider";
import { movePanelTo } from "./panelLayout";
import { seedPersonalWorkspace } from "./personalFixtures";
import { providerMessages } from "./providerRequest";
import { PANEL_CAPTURE_COMMAND_ASK, panelCaptureCommand } from "./scenarios/panelCaptureCommand";

const PANEL = "shaky";

function toolResults(bodies: string[]): string[] {
  return bodies.flatMap((body) =>
    providerMessages(body)
      .filter((message) => message.role === "tool")
      .map((message) => message.text),
  );
}

test.afterEach(endCommands);

for (const rail of ["left", "right"] as const) {
  test(`the command-hosted panel is captured on the ${rail} rail in both themes`, async () => {
    test.setTimeout(180_000);
    const data = scratchDir("infinitary-panel-capture-command-");
    const workspace = seedPersonalWorkspace(
      data,
      join(process.cwd(), "tests/fixtures/personal", PANEL),
      PANEL,
    );
    const env = await runEnv(data);
    for (const args of [
      ["init", "-b", "main"],
      ["add", PANEL],
      ["commit", "-m", "test: seed panel"],
    ])
      execFileSync(
        "git",
        ["-C", workspace, ...APP_GIT_IDENTITY, "-c", "commit.gpgsign=false", ...args],
        {
          stdio: "ignore",
          env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
        },
      );
    const provider = await startMockProvider({ scenarios: [panelCaptureCommand] });
    seedMockModelCatalog(data, mockModelsJson(provider.port));
    const command = run(env);
    try {
      await command.started();
      const opened = await launchApp({ userDataDir: data, reuseMockProvider: provider });
      try {
        await expect
          .poll(() => opened.page.evaluate(() => window.infinitary.devices.thisMac()), {
            timeout: 60_000,
          })
          .toMatchObject({ role: "home", byCommand: true });
        await expect(opened.page.locator(`[data-side-panel="${PANEL}"]`)).toBeVisible({
          timeout: 60_000,
        });
        await movePanelTo(opened.page, PANEL, { x: rail, y: "top" });
        await expect(
          opened.page.locator(`[data-rail="${rail}"] [data-side-panel="${PANEL}"]`),
        ).toBeVisible();
        await askFirstmate(opened.page, PANEL_CAPTURE_COMMAND_ASK);
        const expectedHeader =
          renderCaptureText({ ok: true, id: PANEL, photographed: "docked", images: [] }).split(
            "\n",
          )[0] ?? "";
        await expect
          .poll(
            () =>
              toolResults(provider.requestBodies()).some((text) => text.startsWith(expectedHeader)),
            { timeout: 60_000 },
          )
          .toBe(true);
        const results = toolResults(provider.requestBodies());
        const drawn = mountLine({
          id: PANEL,
          kind: "personal",
          state: "drawn",
          rail,
          version: null,
          why: null,
        });
        expect(results.some((text) => text.includes(drawn))).toBe(true);
        const captured = results.find((text) => text.startsWith(expectedHeader)) ?? "";
        const paths = [...captured.matchAll(/(\/[^\n]+\.png)/g)].map((match) => match[1] ?? "");
        expect(paths).toHaveLength(2);
        const images = paths.map((path, index) => {
          const png = readFileSync(path);
          expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
          const width = png.readUInt32BE(16);
          const height = png.readUInt32BE(20);
          expect(width).toBeGreaterThan(1);
          expect(height).toBeGreaterThan(1);
          return {
            theme: index === 0 ? ("dark" as const) : ("light" as const),
            path,
            width,
            height,
            data: png.toString("base64"),
            mimeType: "image/png" as const,
          };
        });
        expect(captured).toBe(
          renderCaptureText({ ok: true, id: PANEL, photographed: "docked", images }),
        );
      } finally {
        await opened.close();
      }
      command.child.kill("SIGTERM");
      expect(await command.exited, command.error()).toBe(0);
    } finally {
      endCommands();
      await provider.close();
    }
  });
}
