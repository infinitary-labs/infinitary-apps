import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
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
import { PANEL_CAPTURE_COMMAND_ASK, panelCaptureCommand } from "./scenarios/panelCaptureCommand";

const PANEL = "shaky";

function toolResults(bodies: string[]): string[] {
  return bodies.flatMap((body) => {
    try {
      const request = JSON.parse(body) as { messages?: { role: string; content?: unknown }[] };
      return (request.messages ?? []).flatMap((message) =>
        message.role === "tool" && typeof message.content === "string" ? [message.content] : [],
      );
    } catch {
      return [];
    }
  });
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
      const window = await launchApp({ userDataDir: data, reuseMockProvider: provider });
      try {
        await expect(window.page.locator(`[data-side-panel="${PANEL}"]`)).toBeVisible({
          timeout: 60_000,
        });
        await movePanelTo(window.page, PANEL, { x: rail, y: "top" });
        await expect(
          window.page.locator(`[data-rail="${rail}"] [data-side-panel="${PANEL}"]`),
        ).toBeVisible();
        await askFirstmate(window.page, PANEL_CAPTURE_COMMAND_ASK);
        await expect
          .poll(
            () =>
              toolResults(provider.requestBodies()).some((text) =>
                text.startsWith(`Captured "${PANEL}"`),
              ),
            { timeout: 60_000 },
          )
          .toBe(true);
        const results = toolResults(provider.requestBodies());
        expect(results.some((text) => text.includes(`drawn on the ${rail} rail`))).toBe(true);
        const captured = results.find((text) => text.startsWith(`Captured "${PANEL}"`));
        expect(captured).toContain(`This is "${PANEL}" docked`);
        for (const theme of ["dark", "light"] as const) {
          const match = captured?.match(new RegExp(`${theme}: (\\d+)x(\\d+) at ([^\\n]+)`));
          expect(match, theme).not.toBeNull();
          expect(Number(match?.[1])).toBeGreaterThan(1);
          expect(Number(match?.[2])).toBeGreaterThan(1);
          expect(readFileSync(match?.[3] ?? "").subarray(0, 8)).toEqual(
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
          );
        }
      } finally {
        await window.close();
      }
      command.child.kill("SIGTERM");
      expect(await command.exited, command.error()).toBe(0);
    } finally {
      endCommands();
      await provider.close();
    }
  });
}
