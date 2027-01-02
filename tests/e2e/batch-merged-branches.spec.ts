import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { hostRepo, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { openGroup, openRecord, recordCard } from "./rails";
import { ownBatch, ownBatchPrompt, ownBatchTask, ownBatchTitle } from "./scenarios/ownBatch";
import { completionAction, showCard } from "./stack";
import { pressKey } from "./windowKeys";

const PASSED = [{ name: "unit-tests", status: "completed", conclusion: "success" }];
const ORIGIN = "https://github.com/o/meterlab.git";
const ID = "repo-meterlab";

/**
 * #2873: "Once a batch has merged, the app deletes the branch of each change in it where the
 * project lives", "only once its task has closed" and "at the hourly look for leftover batch
 * branches"; a merged change with no pull request is linked to "its merge commit, not its
 * branch's compare page".
 *
 * Crewmates' moves are scripted (`scenarios/ownBatch.ts`); real git supplies their commits, the
 * app's combine and its deletes, and a disposable GitHub serves the project. The app looks at
 * the project's first pass and then hourly: that pass can end before the task closes or after it,
 * so a restart brings a look that is surely after. The completion signal is the
 * hosted repository's own branches. Requires desktop Electron and local git, and shares nothing
 * with another test.
 */
test("a merged change's branch is deleted once its task closed, and an open change's stays (#2873)", async () => {
  test.setTimeout(4 * 60_000);
  const userDataDir = scratchDir("infinitary-batch-merged-branches-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  const hosted = hostRepo(github, repoDir, ORIGIN);
  github.setChecks(PASSED);
  github.setOpenedChecks(PASSED);
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: ID,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: ORIGIN,
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();

  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios: [ownBatch],
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched: LaunchedApp | undefined = await launch();
  const page = () => {
    if (!launched) throw new Error("The app is open");
    return launched.page;
  };
  const cardTitles = async () =>
    (await page().evaluate(() => window.infinitary.cards.list())).map((card) => card.title);
  const task = async (change: string) =>
    (await page().evaluate(() => window.infinitary.tasks.board())).tasks.find(
      ({ title }) => title === ownBatchTask("meterlab", change),
    );
  const branchOf = async (change: string) => {
    const branch = (await task(change))?.repo?.branch;
    if (!branch) throw new Error(`The task for ${change} has no branch`);
    return branch;
  };
  const branches = () =>
    hosted("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads").split("\n");

  try {
    const changes = ["legend", "axis"];
    const input = promptInput(page());
    await input.fill(ownBatchPrompt("meterlab", changes));
    await input.press("Enter");
    await expect
      .poll(async () => (await cardTitles()).sort(), { timeout: 120_000 })
      .toEqual(changes.map(ownBatchTitle).sort());
    const merged = await branchOf("legend");
    const open = await branchOf("axis");
    expect(branches()).toEqual(expect.arrayContaining([merged, open]));

    await showCard(page(), ownBatchTitle("legend"));
    await pressKey(await completionAction(page(), ownBatchTitle("legend")), "Enter");
    await expect.poll(async () => (await task("legend"))?.status, { timeout: 60_000 }).toBe("done");

    await launched.close();
    launched = undefined;
    launched = await launch();
    await expect.poll(branches, { timeout: 30_000 }).not.toContain(merged);
    expect(branches()).toContain(open);

    const done = await task("legend");
    expect(done).toMatchObject({ status: "done", closedReason: "merged" });
    await openGroup(page(), "landed");
    await openRecord(page(), done?.key ?? "", done?.id ?? "");
    await expect(
      recordCard(page()).locator("[data-record-context]").getByRole("link"),
    ).toHaveAttribute(
      "href",
      `https://github.com/o/meterlab/commit/${hosted("rev-parse", "main")}`,
    );
  } finally {
    await launched?.close();
    await github.close();
  }
});
