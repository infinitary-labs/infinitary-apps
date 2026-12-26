import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { joinHome } from "../../src/core/helper/join";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { deviceLabel } from "../../src/shared/devices";
import { englishOf, wordSaid } from "../../src/shared/i18n/said";
import {
  standInFolderLog,
  standInPrivacyLog,
  standInRecorderLog,
} from "../helpers/privacyLogStandIn";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import { crewRoster } from "./crewRoster";
import { BUILDER, openDevices, seedRemotePairing } from "./deviceFixtures";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { type LaunchedApp, launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import {
  expandDock,
  openRecord,
  pressRow,
  recordCard,
  restOnRow,
  rowSummary,
  showRecordTab,
  taskFact,
} from "./rails";
import { BASIS_PROBE, basisPlacement } from "./scenarios/basisPlacement";
import { starterFor } from "./starters";
import { MAC_ONLY_TAG } from "./tags";
import { pressKey, pressWindowKey, typeInto } from "./windowKeys";

/** Diagnostic only, never merged: pictures of the task and Devices while macOS holds a question. */
test.skip(process.platform !== "darwin", "the privacy log and the dialog are macOS's");

import { resizeWindow } from "./layout";
import { heroShot, windowShot } from "./pictures";

const GROK = starterFor("xai", "medium");
const PRIVACY_LOG = "INFINITARY_PRIVACY_LOG";
const logBefore = process.env[PRIVACY_LOG];
const runs: HelperRun[] = [];
const apps: LaunchedApp[] = [];
test.afterEach(async () => {
  await Promise.all(runs.splice(0).map((run) => run.stop()));
  if (logBefore === undefined) delete process.env[PRIVACY_LOG];
  else process.env[PRIVACY_LOG] = logBefore;
  await catalogRefreshesSettled();
  for (const app of apps.splice(0)) await app.close();
});

function projectWithOrigin(): string {
  const root = scratchDir("infinitary-e2e-mac-question-");
  const origin = join(root, "origin.git");
  const git = (cwd: string, args: string[]) => execFileSync("git", args, { cwd });
  git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  const website = join(root, "website");
  git(root, ["clone", "--quiet", origin, website]);
  writeFileSync(join(website, "README.md"), "# website\n");
  git(website, ["add", "-A"]);
  git(website, ["-c", "user.name=E2E", "-c", "user.email=e2e@localhost", "commit", "-qm", "start"]);
  git(website, ["push", "--quiet", "origin", "HEAD:main"]);
  return website;
}

function seedGrokKey(dir: string): void {
  seedAccountStore(dir, "xai", "acct_crew");
  seedAccountAuth(dir, "xai", "acct_crew", { xai: { type: "api_key", key: "disposable-key" } });
  seedAccountRegistry(dir, [
    {
      id: "acct_crew",
      providerId: "xai",
      kind: "api_key",
      label: "Crew",
      enabled: true,
      createdAt: 1,
    },
  ]);
}

function grokModels(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers.xai = {
    ...config.providers[MOCK_PROVIDER_ID],
    models: [{ id: GROK, name: "Mock Grok", input: ["text", "image"] }],
  };
  return JSON.stringify(config);
}

const OUT = join(process.cwd(), "playwright-report", "alone");
const NAME = "before" as string;
test("pictures: other apps' data on the home", async () => {
  const fixture = await crewRoster(1, {
    idPrefix: "p",
    title: () => "Find the retained archive",
    note: () => "Searching for the retained archive.",
  });
  const log = standInPrivacyLog();
  const app = await launchApp({
    ...fixture,
    withMockProvider: true,
    deviceScaleFactor: 2,
    env: { ...fixture.env, INFINITARY_PRIVACY_LOG: log.program, INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  apps.push(app);
  const { page } = app;
  await resizeWindow(app.app, page, { width: 1280, height: 860 });
  const task = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
    (t) => t.id === "p-0",
  );
  if (!task) throw new Error("none");
  await expandDock(page, "now");
  await log.ask(join(fixture.userDataDir, "crew", "0"));
  await page.waitForTimeout(6000);
  await openRecord(page, task.key, task.id);
  await showRecordTab(page, "info");
  await page.waitForTimeout(1500);
  await windowShot(page, join(OUT, `${NAME}-home-app-data.png`));
  throw new Error("Pictures taken: the workflow keeps them only for a failed test");
});
test("pictures: Documents on a second Mac", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-e2e-mac-question-home-");
  seedGrokKey(userDataDir);
  const launch = async (env: Record<string, string> = {}) => {
    const app = await launchApp({
      userDataDir,
      withMockProvider: true,
    deviceScaleFactor: 2,
      scenarios: [basisPlacement],
      modelsJson: grokModels,
      env: { [PRIVACY_LOG]: standInFolderLog().program, INFINITARY_DEVICE_NAME: "MacBook Pro", ...env },
    });
    apps.push(app);
    return app;
  };
  let app = await launch();
  const invite = await app.page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
  const dataDir = scratchDir("infinitary-e2e-mac-question-computer-");
  const joined = await joinHome({
    text: invite.link,
    dataDir,
    io: { say: () => {}, ask: async () => "yes" },
    device: { name: "Mac mini", user: BUILDER },
    timeoutMs: 5_000,
  });
  if (!joined.ok) throw new Error(joined.reason);
  const { deviceId } = joined.grant;
  await app.close();
  apps.splice(0);
  seedRemotePairing(userDataDir, deviceId, "192.168.4.48:47623");
  writeFileSync(
    join(userDataDir, "devices", "ssh.json"),
    JSON.stringify({
      version: 1,
      devices: { [deviceId]: { address: "sam@studio-mac.local", connection: "network" } },
    }),
    { mode: 0o600 },
  );
  app = await launch({ INFINITARY_SSH: "/usr/bin/false" });
  const port = app.mockProvider?.port;
  if (!port) throw new Error("no provider");
  seedGrokKey(dataDir);
  mkdirSync(join(dataDir, "pi-base"), { recursive: true });
  writeFileSync(join(dataDir, "pi-base", "models.json"), grokModels(port));
  const log = standInFolderLog();
  process.env[PRIVACY_LOG] = log.program;
  const helper = startHelper({ dataDir, say: () => {}, retryMs: [50], log: () => {} });
  if (!helper.ok) throw new Error(helper.reason);
  runs.push(helper.run);
  await expect
    .poll(() => helper.run.state().contact, { timeout: FIRST_CONTACT_TIMEOUT_MS })
    .toBe("in-reach");
  const { page } = app;
  await resizeWindow(app.app, page, { width: 1280, height: 860 });
  const task = await commission(app, deviceId);
  await expandDock(page, "now");
  await log.hold(join(dataDir, "worktrees", task.id));
  await page.waitForTimeout(12000);
  await openRecord(page, task.key, task.id);
  await showRecordTab(page, "info");
  await page.waitForTimeout(1500);
  await windowShot(page, join(OUT, `${NAME}-second-mac.png`));
  if (NAME === "after") {
    const row = recordCard(page).locator(`[data-mac-prompt="${deviceId}"]`);
    await heroShot(app.app, page, {
      region: recordCard(page),
      anchors: [row],
      name: "macos-questions-on-the-task",
      dir: OUT,
    });
  }
  await openDevices(page);
  await page.waitForTimeout(1500);
  await windowShot(page, join(OUT, `${NAME}-devices.png`));
  await log.answer("allowed");
  await expect.poll(() => log.ended()).toBe("143");
  throw new Error("Pictures taken: the workflow keeps them only for a failed test");
});
/** Has Firstmate start one task on the second Mac, and waits until its crewmate rests with the task open. */
async function commission(
  app: LaunchedApp,
  deviceId: string,
): Promise<{ id: string; key: string }> {
  const { page } = app;
  if (!app.mockProvider) throw new Error("Asking Firstmate needs the mock provider");
  const { repo } = await page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result;
    },
    { path: projectWithOrigin(), device: deviceId },
  );
  const title = "Sort the invoices";
  const words = `${BASIS_PROBE}: ${title}.`;
  await waitForFirstmateIdle(page);
  const answer = app.mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [
      {
        name: "spawn_crewmate",
        args: {
          title,
          goal: words,
          user_words: words,
          repo_id: repo.id,
          shape: { kind: "fix", skipped_plan_because: "A bounded journey" },
        },
      },
    ],
  );
  const input = promptInput(page);
  await pressWindowKey(app.app, "l", ["meta"]);
  await expect(input).toBeFocused();
  await input.press("ControlOrMeta+A");
  await typeInto(input, words);
  await input.press("Enter");
  await expect.poll(answer.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });
  const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
  const task = tasks.find((each) => each.title === title);
  if (!task) throw new Error(`No task "${title}" was started`);
  const detail = () => page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
  await expect.poll(async () => (await detail()).outcome, { timeout: 90_000 }).toBeTruthy();
  await expect.poll(async () => (await detail()).activity).toBe("idle");
  expect((await detail()).executionDeviceId).toBe(deviceId);
  return { id: task.id, key: task.key };
}
