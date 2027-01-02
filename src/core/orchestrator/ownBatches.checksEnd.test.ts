import type { CheckItem } from "@shared/checkSnapshot";
import { describe, expect, it } from "vitest";
import {
  approvalOf,
  branchOf,
  EXPORT,
  home,
  LEGEND,
  PARSER,
  REPO,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeCheck } from "../forge";
import { taskWaitsOf } from "../tasks/taskWaits";
import { keptMergeRestsNow } from "./mergeAuthorization";
import { repairsHeldBatch } from "./ownBatches";
import { quietWhileResting } from "./restingBuilder";
import { type RunReading, RunWatcher } from "./runWatch";
import type { TypedWake } from "./wakes";

// Intent: batch #4073 sat ready from 8:55 to 9:46 PM while its repair's own approved fix waited
// for that batch, and nobody was told. The ask, in its three cases: a pass of the repair's own
// rerun wakes its crewmate; the end of the held batch's checks wakes it once with every failed
// check; and "the notice for a batch that nothing moves goes out when the repair's only wait is
// its own fix's place in the batch line". "No check is weakened or skipped, and no batch is
// released by itself."

const red = (name: string): ForgeCheck => ({ name, state: "failure" });
const green = (name: string): ForgeCheck => ({ name, state: "success" });
const runs = (name: string): ForgeCheck => ({ name, state: "pending" });
/** The app's own check for a change's place in the batch line. */
const PLACE: CheckItem = { name: "infinitary/queue", state: "pending" };

/**
 * A batch of two held on its first failed check while another runs, and its recorded repair,
 * whose own fix is approved and waits in the batch line with its checks done.
 */
async function heldWithApprovedRepair() {
  const at = home(undefined, { stalled: true });
  at.approve(PARSER);
  at.approve(EXPORT);
  await at.pass();
  const head = at.forge.batchHead;
  at.forge.report([red("unit-tests"), runs("journeys")]);
  await at.pass();
  insertTask(at.tasks, { id: LEGEND.id, repoId: REPO, branch: branchOf(LEGEND) });
  expect(await at.batches().markRepair(REPO, LEGEND.id)).toBeUndefined();
  seedDelivery(at.tasks, LEGEND.id, {
    mode: "queue-pr",
    headSha: LEGEND.head,
    checks: { headSha: LEGEND.head, items: [{ name: "build", state: "success" }, PLACE] },
    ciWatch: { head: LEGEND.head, since: 1, nextAt: 2, tries: 1 },
    mergeAuthorization: approvalOf(LEGEND, {
      waiting: { on: "queue", head: LEGEND.head, at: 1 },
    }),
  } as Parameters<typeof seedDelivery>[2]);
  const record = () => {
    const found = at.tasks.get(LEGEND.id);
    if (!found) throw new Error("the repair's task is gone");
    return found;
  };
  expect(keptMergeRestsNow(record(), at.tasks.graph)).toBe(true);
  const stillHeld = () => {
    expect(at.record().open).toMatchObject({ head, hold: { head } });
    expect(at.forge.calls.filter((call) => call.startsWith("putIn"))).toEqual([]);
  };
  return { at, head, record, stillHeld };
}

describe("a held batch whose repair's own approved fix waits in line", () => {
  it("wakes the repair's crewmate when a run it watches passes, and no other approved one's", async () => {
    const { at, head, record, stillHeld } = await heldWithApprovedRepair();
    const watch = { runId: 7, name: "batch", attempt: 2, since: 1, nextAt: 2, failureSeen: false };
    const run = {
      id: 7,
      name: "batch",
      headSha: head,
      branch: at.record().open?.branch ?? "",
      attempt: 2,
      status: "completed" as const,
      conclusion: "success",
      url: "https://github.com/acme/meter/actions/runs/7",
    };
    const reading: RunReading = { run, list: { jobs: [], total: 0, complete: true } };
    const heard = async (taskId: string) => {
      const wakes: TypedWake[] = [];
      const delivery = at.tasks.get(taskId)?.delivery;
      seedDelivery(at.tasks, taskId, { ...delivery, runWatches: [watch] });
      await new RunWatcher({
        tasks: at.tasks,
        inbox: { woken: () => false },
        read: async () => reading,
        steer: async (_task, wake) => {
          wakes.push(wake);
        },
        repairsHeld: (id) =>
          repairsHeldBatch({ tasks: at.tasks, repos: at.repos, batches: at.batches() }, id),
      }).poll(10);
      return wakes.map((wake) => wake.facts);
    };
    const [passed] = await heard(LEGEND.id);
    expect(passed).toMatchObject({ kind: "run-watch", outcome: "passed" });
    expect(quietWhileResting(passed, record())).toBe(false);
    // A member's approved crewmate, whose change the repair answers for, still rests through one.
    const [member] = await heard(PARSER.id);
    expect(member).toMatchObject({ kind: "run-watch", outcome: "passed" });
    expect(quietWhileResting(member, record())).toBe(true);
    stillHeld();
  });

  it("wakes the repair's crewmate once when the batch's checks end, with every failed check", async () => {
    const { at, head, record, stillHeld } = await heldWithApprovedRepair();
    const steered = at.heard.steered.length;
    at.forge.report([red("unit-tests"), red("journeys"), runs("Run again · unit-tests")]);
    await at.pass();
    expect(at.heard.steered).toHaveLength(steered);
    at.forge.report([red("unit-tests"), red("journeys"), green("Run again · unit-tests")]);
    await at.pass();
    await at.pass();
    at.restart();
    await at.pass();
    const told = at.heard.steered.slice(steered);
    expect(told).toEqual([
      {
        taskId: LEGEND.id,
        wake: {
          facts: {
            kind: "batch-checks-ended",
            head,
            change: "#31",
            url: "https://github.com/acme/meter/pull/31",
            failed: [
              { name: "unit-tests", also: [{ name: "Run again · unit-tests", state: "success" }] },
              { name: "journeys", also: [] },
            ],
          },
        },
      },
    ]);
    expect(quietWhileResting(told[0]?.wake.facts, record())).toBe(false);
    stillHeld();
  });

  it("tells the first mate nothing moves it when the repair waits only for its fix's place in line", async () => {
    const { at, head, record, stillHeld } = await heldWithApprovedRepair();
    at.forge.report([red("unit-tests"), green("journeys")]);
    await at.pass();
    const board = () => {
      const waits = taskWaitsOf({ record: record(), holding: [], since: {}, decision: false });
      const row = { id: LEGEND.id, status: "active", activity: "idle", waitingCardId: null };
      at.board.splice(0, at.board.length, { ...row, waits });
    };
    const look = () => at.heard.ticks.find((tick) => tick.name === "batches-stalled")?.run(0);
    const stalled = () =>
      at.heard.told.flatMap(({ wake }) =>
        wake.facts.kind === "batch-stalled" ? [wake.facts] : [],
      );
    // While a check of the fix's own runs, its end still moves the repair.
    const delivery = record().delivery;
    const reading = (items: CheckItem[]) =>
      seedDelivery(at.tasks, LEGEND.id, {
        ...delivery,
        checks: { headSha: LEGEND.head, items },
      } as Parameters<typeof seedDelivery>[2]);
    reading([{ name: "build", state: "pending" }, PLACE]);
    board();
    look();
    look();
    expect(stalled()).toEqual([]);
    reading([{ name: "build", state: "success" }, PLACE]);
    board();
    look();
    look();
    look();
    expect(stalled()).toEqual([
      {
        kind: "batch-stalled",
        project: { id: REPO, name: "meter" },
        change: "#31",
        url: "https://github.com/acme/meter/pull/31",
        head,
        checks: ["unit-tests"],
        repair: { task: at.tasks.get(LEGEND.id)?.key, status: "active", activity: "idle" },
      },
    ]);
    stillHeld();
  });
});

describe("who hears that a held batch's checks ended", () => {
  const ended = (at: ReturnType<typeof home>) =>
    at.heard.steered.flatMap(({ taskId, wake }) =>
      wake.facts.kind === "batch-checks-ended" ? [{ taskId, facts: wake.facts }] : [],
    );

  it("is nobody while no repair is recorded, and a batch of one's own crewmate", async () => {
    const several = home();
    several.approve(PARSER);
    several.approve(EXPORT);
    await several.pass();
    several.forge.report([red("unit-tests"), runs("lint")]);
    await several.pass();
    several.forge.report([red("unit-tests"), green("lint")]);
    await several.pass();
    expect(ended(several)).toEqual([]);

    const one = home();
    one.approve(PARSER);
    await one.pass();
    one.forge.report([red("unit-tests"), runs("lint")]);
    await one.pass();
    one.forge.report([red("unit-tests"), red("lint")]);
    await one.pass();
    expect(ended(one)).toMatchObject([
      {
        taskId: PARSER.id,
        facts: { own: true, failed: [{ name: "unit-tests" }, { name: "lint" }] },
      },
    ]);
  });

  it("is the repair filed beside the record, and never one whose task closed", async () => {
    const at = home();
    at.approve(PARSER);
    at.approve(EXPORT);
    await at.pass();
    at.forge.report([red("unit-tests"), runs("lint")]);
    await at.pass();
    insertTask(at.tasks, { id: "repair04", repoId: REPO, branch: "fm/task-repair04" });
    at.forge.report([red("unit-tests"), green("lint")]);
    // Filed while a pass runs, which keeps the record it read.
    await at.duringPass(() => {
      expect(at.batches().markRepair(REPO, "repair04")).toBeUndefined();
    });
    expect(ended(at).map(({ taskId }) => taskId)).toEqual(["repair04"]);
    at.tasks.close("repair04", { status: "dropped", reason: "cancelled", actor: "captain" });
    at.forge.report([red("unit-tests"), red("lint")]);
    await at.pass();
    expect(ended(at)).toHaveLength(1);
  });
});
