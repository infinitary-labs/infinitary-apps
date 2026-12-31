import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import batchesManifest from "../../resources/runbooks/batches/panel/manifest.json" with {
  type: "json",
};
import { LEFT_OUT_WORDS } from "../../src/core/batches/combine";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { TaskService } from "../../src/core/tasks/taskService";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { type BatchMember, type BatchRecord, EMPTY_BATCH_RECORD } from "../../src/shared/batches";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { batchesPanel, PANEL } from "./batchPanelFixtures";
import { panelBody } from "./frames";
import { hostRepo, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import { ownBatchStop, ownBatchStopPrompt } from "./scenarios/ownBatchStop";
import {
  ownWork,
  ownWorkPrompt,
  type Part,
  partTask,
  partTitle,
  REBUILT_FILE,
  rebuildOn,
} from "./scenarios/ownWork";
import { completionAction, showCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

const PASSED = [{ name: "unit-tests", status: "completed", conclusion: "success" }];
const RUNNING = [{ name: "unit-tests", status: "in_progress", conclusion: null }];
const REPO = "repo-meterlab";
const ORIGIN = "https://github.com/o/meterlab.git";
const TIP_REF = "refs/infinitary/practice/tip";

type Launched = Awaited<ReturnType<typeof launchApp>>;

/** A project on batches of its own over real git and a disposable GitHub, and the app on it. */
async function meterlab(prefix: string, saved: Partial<BatchRecord> = {}) {
  const userDataDir = scratchDir(prefix);
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  const hosted = hostRepo(github, repoDir, ORIGIN);
  github.setChecks(PASSED);
  github.setOpenedChecks(RUNNING);
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: REPO,
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: ORIGIN,
    runsOn: null,
    delivery: "queue-pr",
    rigor: "quick",
  });
  new RepoRegistry(db, userDataDir).recordBatch(REPO, { ...EMPTY_BATCH_RECORD, ...saved });
  seedHostedOrigins(db, userDataDir);
  db.close();
  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios: [ownBatchStop, ownWork],
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  const read = {
    task: (id: string) => readSavedData(userDataDir, (data) => new TaskStore(data).get(id)),
    batch: () =>
      readSavedData(userDataDir, (data) => new RepoRegistry(data, userDataDir).get(REPO)?.batch),
  };
  const recorded = (id: string, head: string) =>
    read.task(id)?.delivery?.ownWork?.find((work) => work.head === head);
  /** The commits a batch's branch adds to the default branch, each with the files it changes. */
  const carried = (branch: string) =>
    hosted("log", "--reverse", "--format=%H", `main..refs/heads/${branch}`)
      .split("\n")
      .filter(Boolean)
      .map((commit) => [
        hosted("show", "--no-patch", "--format=%s", commit),
        hosted("show", "--name-only", "--format=", commit).split("\n"),
      ]);
  /** The waiting batch's tip the project's folder keeps across a restart (`src/core/batches/tip.ts`). */
  const local = (...args: string[]) => hosted("-C", repoDir, ...args);
  const tip = (): { members: { member: BatchMember }[] } | undefined => {
    if (!local("for-each-ref", TIP_REF)) return undefined;
    return JSON.parse(local("cat-file", "blob", TIP_REF));
  };
  const keepTip = (kept: ReturnType<typeof tip>) => {
    const file = join(userDataDir, "kept-tip.json");
    // e2e-fixture: input -- the tip an earlier build kept in the project, which git reads from a file.
    writeFileSync(file, JSON.stringify(kept));
    local("update-ref", TIP_REF, local("hash-object", "-w", file));
  };
  const files = (branch: string) =>
    hosted("ls-tree", "-r", "--name-only", `refs/heads/${branch}`).split("\n").filter(Boolean);
  return { userDataDir, github, hosted, launch, ...read, recorded, carried, files, tip, keepTip };
}

function onPage({ page }: Launched) {
  const cardTitles = async () =>
    (await page.evaluate(() => window.infinitary.cards.list())).map((card) => card.title);
  return {
    cardTitles,
    asks: async (words: string) => {
      const input = promptInput(page);
      await input.fill(words);
      await input.press("Enter");
    },
    idOf: async (part: Part) => {
      const title = partTask("meterlab", part);
      const { tasks } = await page.evaluate(() => window.infinitary.tasks.board());
      return tasks.find((task) => task.title === title)?.id ?? "";
    },
    shows: (part: Part) => expect.poll(cardTitles, { timeout: 120_000 }).toContain(partTitle(part)),
    approve: async (part: Part) => {
      const title = partTitle(part);
      await showCard(page, title);
      await pressKey(await completionAction(page, title), "Enter");
      await expect.poll(cardTitles, { timeout: 20_000 }).not.toContain(title);
    },
  };
}

/** What a step read, kept beside the run as the live check's transcript. */
async function keep(name: string, facts: unknown): Promise<void> {
  const body = JSON.stringify(facts, null, 2);
  await test.info().attach(name, { body, contentType: "application/json" });
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  if (evidence) writeFileSync(join(evidence, `${name}.json`), body);
}

/**
 * The ask: a change's own work is worked out once, when its version is offered for merging, and
 * every later step reads that record; "a live check of a stacked and a rebuilt change", and
 * "Where the branch holds other work its base does not account for ... refuse the offer and say
 * what passes".
 *
 * - Promised result: the version that holds a change nobody approved gets no merge card, and the
 *   one without it does; a change built on another's approved version counts and carries only its
 *   own file; one rebuilt on the open batch's version carries its earlier file and its new one,
 *   and nothing of a change that then left the batch.
 * - Data: three crewmates' real commits; real git for the combine and the push, and a stand-in
 *   GitHub that serves the batch pull requests and their checks.
 * - Completion signal: the batch branches' commits on that GitHub's repository.
 * - Platform prerequisites: desktop Electron and local git.
 * - Shared resources: none; its own userData, HOME and GitHub stand-in.
 */
test("a stacked and a rebuilt change each go in a batch as their own work, and a version holding unapproved work gets no merge card", async () => {
  test.setTimeout(6 * 60_000);
  const at = await meterlab("infinitary-own-work-");
  const launched = await at.launch();
  try {
    const { asks, idOf, shows, approve } = onPage(launched);
    const { page } = launched;
    await asks(ownWorkPrompt("meterlab", ["dates", "legend", "export"]));
    await shows("dates");
    await shows("export");
    const ids = { dates: await idOf("dates"), export: await idOf("export") };
    const gap = (batchGap: number | null) =>
      page.evaluate(([id, changes]) => window.infinitary.repos.configure(id, changes), [
        REPO,
        { batchGap },
      ] as const);
    const headOf = (id: string) => at.hosted("rev-parse", `refs/heads/${at.task(id)?.branch}`);
    const dates = headOf(ids.dates);
    const first = headOf(ids.export);

    // The export's version that took in the dates was refused; the one without them is offered.
    const refusal = () =>
      (launched.mockProvider?.requestBodies() ?? [])
        .map((body) => /Card refused: [^"]*/.exec(body)?.[0])
        .find(Boolean);
    await expect.poll(refusal, { timeout: 30_000 }).toContain(dates);
    const main = at.hosted("rev-parse", "main");
    expect(at.task(ids.export)?.delivery?.ownWork?.map(({ head }) => head)).toEqual([first]);
    expect(at.recorded(ids.export, first)).toMatchObject({ base: main, under: [] });
    await keep("offer-refused", {
      refused: refusal(),
      offered: at.recorded(ids.export, first),
    });

    // The legend starts at the dates' approved version and counts only its own line.
    await approve("dates");
    await expect.poll(() => idOf("legend"), { timeout: 60_000 }).not.toBe("");
    const legendId = await idOf("legend");
    await shows("legend");
    const legend = headOf(legendId);
    expect(at.recorded(legendId, legend)).toMatchObject({
      base: dates,
      under: [{ taskId: ids.dates, head: dates }],
    });
    await expect
      .poll(() => at.task(legendId)?.delivery?.changeLines, { timeout: 30_000 })
      .toMatchObject({ head: legend, added: 1, deleted: 0 });
    await approve("legend");
    await approve("export");

    // The dates' batch opened at their approval. A change built on theirs goes in a batch once
    // their task closed, so the project's batch gap holds the next batch until then.
    await expect.poll(() => at.github.pulls().length, { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          at
            .batch()
            ?.checked?.entries.filter(({ state }) => state === "fits")
            .map(({ taskId }) => taskId)
            .sort(),
        { timeout: 60_000 },
      )
      .toEqual([legendId, ids.export].sort());
    await gap(60);
    at.github.setPullChecks(100, PASSED);
    await expect.poll(() => at.task(ids.dates)?.status, { timeout: 60_000 }).toBe("done");
    expect(at.github.pulls().length).toBe(1);
    await gap(null);
    await expect.poll(() => at.github.pulls().length, { timeout: 60_000 }).toBe(2);
    const branch = at.github.pulls()[1]?.branch ?? "";
    // A batch takes its changes in the order they joined the waiting batch, where a change built
    // on another joins once that one landed.
    const commits = at.carried(branch);
    expect(commits).toHaveLength(2);
    expect(Object.fromEntries(commits)).toEqual({
      [partTitle("legend")]: ["legend.txt"],
      [partTitle("export")]: ["export.txt"],
    });
    const version = at.hosted("rev-parse", `refs/heads/${branch}`);
    await keep("stacked-change", {
      recorded: at.recorded(legendId, legend),
      lines: at.task(legendId)?.delivery?.changeLines,
      batch: { version, carries: at.carried(branch) },
    });

    // The export starts again on that batch's version, which carries the legend and its own file.
    await page.evaluate(([id, words]) => window.infinitary.task.steer(id, words), [
      ids.export,
      rebuildOn(version),
    ] as const);
    await expect.poll(() => headOf(ids.export), { timeout: 60_000 }).not.toBe(first);
    await shows("export");
    const rebuilt = headOf(ids.export);
    const work = at.recorded(ids.export, rebuilt);
    expect(work?.on?.head).toBe(version);
    expect(work?.under).toEqual([{ taskId: legendId, head: legend }]);
    await approve("export");

    // The legend leaves: the rebuilt export goes in whole, without it.
    await asks(ownBatchStopPrompt(legendId));
    await expect
      .poll(() => at.task(legendId)?.delivery?.mergeAuthorization?.status, { timeout: 30_000 })
      .toBe("revoked");
    const holding = () => {
      const open = at.github.pulls().findLast((pull) => !pull.merged && !pull.closed);
      return open ? at.carried(open.branch) : [];
    };
    await expect
      .poll(holding, { timeout: 60_000 })
      .toEqual([[partTitle("export"), [REBUILT_FILE, "export.txt"]]]);
    const last = at.github.pulls().findLast((pull) => !pull.merged && !pull.closed)?.branch ?? "";
    expect(at.files(last)).toEqual(["dates.txt", REBUILT_FILE, "export.txt"]);
    await keep("rebuilt-change", { recorded: work, batch: { carries: holding() } });
  } finally {
    await launched.close();
    await at.github.close();
  }
});

/**
 * The ask: "a live check of a stacked ... change": one batch takes a change and the one built on it.
 *
 * - Promised result: with batches paused until both are approved, Start now opens one batch that
 *   holds one commit for each, and the stacked one's commit changes only its own file.
 * - Data: two crewmates' real commits, the second begun at the first's approved version.
 * - Completion signal, platform prerequisites and shared resources: as above.
 */
test("a change and the one stacked on it go in one batch as one commit each", async () => {
  test.setTimeout(5 * 60_000);
  const at = await meterlab("infinitary-own-work-pair-", { paused: { at: Date.now() } });
  const launched = await at.launch();
  try {
    const { asks, idOf, shows, approve } = onPage(launched);
    const { page } = launched;
    await asks(ownWorkPrompt("meterlab", ["dates", "legend"]));
    await shows("dates");
    await approve("dates");
    await shows("legend");
    const ids = { dates: await idOf("dates"), legend: await idOf("legend") };
    const headOf = (id: string) => at.hosted("rev-parse", `refs/heads/${at.task(id)?.branch}`);
    const [dates, legend] = [headOf(ids.dates), headOf(ids.legend)];
    const work = at.recorded(ids.legend, legend);
    expect(work).toMatchObject({ base: dates, under: [{ taskId: ids.dates, head: dates }] });
    await approve("legend");
    await expect
      .poll(() => at.tip()?.members.map(({ member }) => member.taskId), { timeout: 60_000 })
      .toEqual([ids.dates, ids.legend]);
    expect(at.github.pulls()).toEqual([]);

    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const start = panelBody(page, PANEL).locator(`[data-batches-stop="start-now:${REPO}"]`);
    await focusOn(start);
    await pressKey(start, "Enter");
    await expect.poll(() => at.github.pulls().length, { timeout: 60_000 }).toBe(1);
    const branch = at.github.pulls()[0]?.branch ?? "";
    const carries = at.carried(branch);
    expect(carries).toEqual([
      [partTitle("dates"), ["dates.txt"]],
      [partTitle("legend"), ["legend.txt"]],
    ]);
    const approved = { dates, legend };
    const version = at.hosted("rev-parse", `refs/heads/${branch}`);
    await keep("stacked-pair", { approved, recorded: work, batch: { version, carries } });
  } finally {
    await launched.close();
    await at.github.close();
  }
});

/**
 * The ask: "A change in line at the update gets its record on the first pass; one that cannot is
 * sent back with that reason."
 *
 * - Promised result: of two approved changes waiting in line in a record from before own work was
 *   kept, the one it can be told of gets its record and goes in the batch, and the one built on a
 *   batch version whose changes that record cannot say is left out with that reason.
 * - Data: two crewmates' real commits, and the saved record with every trace of own work taken out.
 * - Completion signal: the project's saved batch record after the app starts again.
 * - Platform prerequisites and shared resources: as above.
 */
test("changes in line from before own work was kept get their record on the first pass, or are left out with why", async () => {
  test.setTimeout(5 * 60_000);
  const at = await meterlab("infinitary-own-work-update-", { paused: { at: Date.now() } });
  let launched = await at.launch();
  try {
    const before = onPage(launched);
    await before.asks(ownWorkPrompt("meterlab", ["dates", "axis"]));
    for (const part of ["dates", "axis"] as const) {
      await before.shows(part);
      await before.approve(part);
    }
    const ids = { dates: await before.idOf("dates"), axis: await before.idOf("axis") };
    const inLine = () => at.batch()?.line.map(({ taskId }) => taskId);
    await expect.poll(inLine, { timeout: 30_000 }).toEqual([ids.dates, ids.axis]);
    // The waiting batch was tried with both, and its tip stays for the next start.
    const practiced = () => at.tip()?.members.map(({ member }) => member.taskId);
    await expect.poll(practiced, { timeout: 60_000 }).toEqual([ids.dates, ids.axis]);
    await launched.close();

    // The record and that tip as an earlier build left them: no own work, and the axis' first
    // commit is the version of a batch that ended, whose changes the record never said.
    const axis = at.batch()?.line.find(({ taskId }) => taskId === ids.axis)?.head ?? "";
    const under = at.hosted("rev-parse", `${axis}^`);
    const db = openDatabase(at.userDataDir);
    const repos = new RepoRegistry(db, at.userDataDir);
    const batch = repos.get(REPO)?.batch as BatchRecord;
    // Batches go again, so the first pass forms one.
    const { checked: _checked, paused: _paused, ...rest } = batch;
    repos.recordBatch(REPO, {
      ...rest,
      line: batch.line.map(({ work: _work, ...change }) => change),
      endedVersions: [{ head: under, tasks: ["task-gone"], at: Date.now() }],
    });
    const tasks = new TaskService({ db });
    for (const id of Object.values(ids)) seedDelivery(tasks, id, { ownWork: [] });
    db.close();
    const kept = at.tip();
    for (const { member } of kept?.members ?? []) member.work = undefined;
    at.keepTip(kept);
    expect(at.batch()?.line.map(({ work }) => work)).toEqual([undefined, undefined]);
    await keep("in-line-before-start", at.batch());

    launched = await at.launch();
    await expect
      .poll(
        () =>
          at.batch()?.open?.members.map(({ taskId, work }) => [taskId, work?.commit !== undefined]),
        {
          timeout: 60_000,
        },
      )
      .toEqual([[ids.dates, true]]);
    // A batch works out a missing record for itself; only the line's pass keeps one on the task.
    const dates = at.batch()?.open?.members[0]?.head ?? "";
    await expect
      .poll(() => at.recorded(ids.dates, dates), { timeout: 30_000 })
      .toMatchObject({ base: at.hosted("rev-parse", "main"), under: [] });
    await expect
      .poll(() => JSON.stringify(at.batch()?.leftOut), { timeout: 30_000 })
      .toContain(LEFT_OUT_WORDS.unknownWork(under));
    await keep("in-line-at-update", at.batch());
  } finally {
    await launched.close();
    await at.github.close();
  }
});
