import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { devNull, userInfo } from "node:os";
import { join } from "node:path";
import { startComputerAccounts } from "@core/helper/accounts";
import { joinHome } from "@core/helper/join";
import { startSignIns } from "@core/helper/signIns";
import { captainTurn, renderWake } from "@core/orchestrator/wakes";
import { catalogRefreshesSettled } from "@core/pi/modelRuntime";
import { expect, test } from "@playwright/test";
import { cleanGitEnv, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { waitForFirstmateIdle } from "./crew";
import { GITHUB_STUB_KEY, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { FIRST_CONTACT_TIMEOUT_MS } from "./helperContact";
import { type HelperRun, startHelper } from "./helperRun";
import { launchApp } from "./launch";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { promptInput } from "./prompt";
import { served } from "./providerRequest";
import {
  helperExistingPush,
  PUSH_EXISTING,
  PUSH_READINGS,
  READY_TO_PUSH,
} from "./scenarios/helperExistingPush";
import { starterFor } from "./starters";

const GIT_PATH = "octo/journey.git";
const SOURCE = `https://github.com/${GIT_PATH}`;
const GROK = starterFor("xai", "medium");

const BASIC_AUTH_PREFIX = /^Basic /;

const GIT_ROUTE = /^route=http:\/\/127\.0\.0\.1:\d+\/forge\/github\.com\/octo\/journey\.git$/m;

const UPDATE_READING = /^update=([0-9a-f]{40})$/m;

const REPLACEMENT_READING = /^replacement=([0-9a-f]{40})$/m;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Git ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function project(root: string) {
  const seed = join(root, "reader");
  const bare = join(root, GIT_PATH);
  git(root, "init", "-q", "-b", "main", seed);
  writeFileSync(join(seed, "README.md"), "# Reading notes\n");
  git(seed, "add", "README.md");
  git(
    seed,
    "-c",
    "user.name=Contributor",
    "-c",
    "user.email=contributor@example.test",
    "commit",
    "-qm",
    "Start reading notes",
  );
  git(root, "clone", "-q", "--bare", seed, bare);
  git(seed, "remote", "add", "origin", SOURCE);
  return { seed, bare };
}

function models(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  config.providers.xai = {
    ...config.providers[MOCK_PROVIDER_ID],
    models: [{ id: GROK, name: "Mock Grok", input: ["text", "image"] }],
  };
  return JSON.stringify(config);
}

function seedGrok(dir: string): void {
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

function runHelper(dataDir: string): HelperRun {
  const started = startHelper({
    dataDir,
    say: () => {},
    retryMs: [50],
    log: () => {},
    gitHelper: join(process.cwd(), "resources", "git-credential-infinitary"),
    signIns: (start) =>
      startSignIns({
        ...start,
        accounts: (accounts) =>
          startComputerAccounts({
            ...accounts,
            clock: false,
            claude: { available: () => false },
          }),
      }),
  });
  if (!started.ok) throw new Error(started.reason);
  return started.run;
}

function tipFrom(readings: string, name: "update" | "replacement"): string {
  const pattern = name === "update" ? UPDATE_READING : REPLACEMENT_READING;
  const tip = readings.match(pattern)?.[1];
  if (!tip) throw new Error(`The shell did not print the ${name} commit.`);
  return tip;
}

// The assigned-branch recovery in docs/forge.md uses live home authority after the helper loses its local records.
test("a restarted helper updates and force-with-lease replaces its already pushed task branch without local ownership records", async () => {
  test.setTimeout(120_000);
  const root = scratchDir("infinitary-helper-git-host-");
  const dataDir = scratchDir("infinitary-helper-git-work-");
  const userDataDir = scratchDir("infinitary-helper-git-home-");
  const out = join(root, "helper-push.txt");
  const { seed, bare } = project(root);
  const host = await startGitHttpHost((authorization) =>
    Buffer.from((authorization ?? "").replace(BASIC_AUTH_PREFIX, ""), "base64")
      .toString()
      .endsWith(`:${GITHUB_STUB_KEY}`),
  );
  host.setRoot(root);
  const github = await startGitHubStub();
  const env = {
    ...github.env,
    PI_OFFLINE: "1",
    INFINITARY_GITHUB_CLI: "none",
    INFINITARY_GIT_UPSTREAM_URL: host.origin,
  };
  const previous = Object.entries(env).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, env);
  seedGrok(userDataDir);
  seedGitHubSignIn(userDataDir);
  seedGrok(dataDir);
  seedGitHubSignIn(dataDir);
  let helper: HelperRun | undefined;
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    app = await launchApp({
      userDataDir,
      withMockProvider: true,
      scenarios: [helperExistingPush(out)],
      modelsJson: models,
      env,
    });
    const { page, mockProvider } = app;
    if (!mockProvider) throw new Error("The stand-in provider did not start.");
    mkdirSync(join(dataDir, "pi-base"), { recursive: true });
    writeFileSync(join(dataDir, "pi-base", "models.json"), models(mockProvider.port));
    const invite = await page.evaluate(() => window.infinitary.devices.invite({ kind: "work" }));
    const joined = await joinHome({
      text: invite.link,
      dataDir,
      io: { say: () => {}, ask: async () => "yes" },
      device: { name: "Build computer", user: { name: "builder", uid: userInfo().uid + 1000 } },
      timeoutMs: 5_000,
    });
    if (!joined.ok) throw new Error(joined.reason);
    const { deviceId } = joined.grant;
    helper = runHelper(dataDir);
    await expect
      .poll(helper.state, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toMatchObject({ contact: "in-reach" });
    const { repo } = await page.evaluate(async (path) => {
      const setup = await window.infinitary.repos.setup({ kind: "adopt", path, name: "Reader" });
      await window.infinitary.repos.configure(setup.repo.id, {
        placementRequirements: { profile: "conversation" },
      });
      return setup;
    }, seed);
    await waitForFirstmateIdle(page);
    const answer = mockProvider.scriptFirstmateTurn(
      served({
        kind: "user",
        origin: "captain",
        body: renderWake(captainTurn(READY_TO_PUSH, false)),
      }),
      [
        {
          name: "spawn_crewmate",
          args: {
            title: READY_TO_PUSH,
            goal: READY_TO_PUSH,
            user_words: READY_TO_PUSH,
            repo_id: repo.id,
            shape: {
              kind: "fix",
              skipped_plan_because: "A one-line reading note",
              runs_on_ask: deviceId,
            },
          },
        },
      ],
    );
    const input = promptInput(page);
    await input.fill(READY_TO_PUSH);
    await input.press("Enter");
    await expect.poll(answer.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });
    const task = await page.evaluate(
      async (title) =>
        (await window.infinitary.tasks.board()).tasks.find((row) => row.title === title),
      READY_TO_PUSH,
    );
    if (!task) throw new Error("The home did not start the reader task.");
    const detail = () => page.evaluate((id) => window.infinitary.tasks.detail(id), task.id);
    await expect
      .poll(detail, { timeout: 60_000 })
      .toMatchObject({ activity: "idle", executionDeviceId: deviceId, outcome: READY_TO_PUSH });
    const copy = join(dataDir, "worktrees", task.id);
    const branch = git(copy, "branch", "--show-current");
    expect((await detail()).repo?.branch).toBe(branch);
    expect(git(copy, "config", "--get", `branch.${branch}.infinitarytask`)).toBe(task.id);
    const ref = `refs/heads/${branch}`;
    const initial = git(copy, "rev-parse", "HEAD");
    git(bare, "update-ref", ref, initial);

    await helper.stop();
    const note = join(dataDir, "task-branches", `${task.id}.json`);
    const created = join(dataDir, "git-endpoint", "created.json");
    unlinkSync(note);
    expect(existsSync(created)).toBe(false);
    helper = runHelper(dataDir);
    await expect
      .poll(helper.state, { timeout: FIRST_CONTACT_TIMEOUT_MS })
      .toMatchObject({ contact: "in-reach" });
    expect(existsSync(note)).toBe(false);
    const steer = await page.evaluate(({ id, words }) => window.infinitary.task.steer(id, words), {
      id: task.id,
      words: PUSH_EXISTING,
    });
    expect(steer).toEqual({ ok: true });
    await expect
      .poll(detail, { timeout: 45_000 })
      .toMatchObject({ executionDeviceId: deviceId, outcome: PUSH_READINGS });

    const readings = readFileSync(out, "utf8");
    const posts = host.seen.filter(
      ({ method, url, status }) =>
        method === "POST" && url === `/${GIT_PATH}/git-receive-pack` && status === 200,
    );
    await test.info().attach("Helper Git transcript", {
      body: `Before: ${initial}\n${readings}\nSuccessful receive-pack requests: ${posts.length}\n`,
      contentType: "text/plain",
    });
    expect(readings).toContain(`branch=${branch}`);
    expect(readings).toMatch(GIT_ROUTE);
    const update = tipFrom(readings, "update");
    const replacement = tipFrom(readings, "replacement");
    expect(readings).toContain(`${update}\t${ref}`);
    expect(readings).toContain("(forced update)");
    expect(readings).toContain("(stale info)");
    expect(readings.trimEnd().endsWith(`${replacement}\t${ref}`)).toBe(true);
    expect(git(bare, "rev-parse", `${update}^`)).toBe(initial);
    expect(git(bare, "rev-parse", `${replacement}^`)).toBe(initial);
    expect(git(bare, "rev-parse", ref)).toBe(replacement);
    expect(posts).toHaveLength(2);
    expect(existsSync(note)).toBe(false);
    expect(existsSync(created)).toBe(false);
  } finally {
    try {
      await helper?.stop();
      await catalogRefreshesSettled();
      await app?.close();
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      await Promise.all([github.close(), host.close()]);
    }
  }
});
