import { describe, expect, it } from "vitest";
import { passMark } from "../scripts/intake-labels.mjs";
import {
  addPull,
  bringUpToDate,
  emptyWorld,
  HAND_OVER,
  HOUR,
  iso,
  mainMoves,
  type Run,
  say,
} from "./helpers/outsideGitHub";
import { allow, end, LINUX, run, startEarlier, waiting } from "./helpers/outsideStart";

// INF-26474: "a reviewed outside version pushed before main repaired its own January tests is handed
// to the crew near its turn, so its review brings main in before its checks start", "each version
// handed over once, whether or not it conflicts". GitHub reruns a run on the merge it first made.
describe("a passed version pushed before main repaired its own tests", () => {
  /** #3406 as GitHub recorded it: pushed and passed on Dec 29, its turn on Jan 2, its contributors run failed four times. */
  const PUSHED = Date.parse("2026-12-29T06:43:19Z");
  const PASSED = Date.parse("2026-12-29T19:56:16Z");
  const TURN = Date.parse("2027-01-02T10:23:43Z");
  const recorded = (pushed = PUSHED, reviewed = true) => {
    const world = emptyWorld();
    world.now = pushed;
    const pull = addPull(world, 3406, "ann", { sha: "8602e598c22ae9ddc19b5b2e8fe9ebe0343d1ba8" });
    world.now = Math.max(pushed, PASSED);
    if (reviewed) say(world, 3406, passMark(pull.head.sha));
    world.now = Math.max(pushed, TURN);
    return { world, pull };
  };
  const HANDED = {
    workflow: HAND_OVER,
    ref: "refs/heads/main",
    inputs: { pull: "3406", version: "8602e598c22ae9ddc19b5b2e8fe9ebe0343d1ba8" },
  };
  const SAYS = "main repaired its own tests after it was pushed, so main must be brought in first";

  it("starts none of its checks and is handed over once, though it does not conflict", async () => {
    const { world, pull } = recorded();
    const { writes, woke, said, failures } = await run(world);
    expect(writes).toEqual([]);
    expect(woke).toEqual([HANDED]);
    expect(said).toContain(`#3406: passed over: ${SAYS}`);
    expect(failures).toEqual([]);
    const again = await run(world);
    expect([again.writes, again.woke]).toEqual([[], []]);
    const byHand = await run(world, { event: "workflow_dispatch", pull: "3406" });
    expect(byHand.said).toContain(`#3406: would not start: ${SAYS}`);
    // Main moving into a conflict with it makes it no second version to hand over.
    mainMoves(pull, false);
    expect((await run(world)).woke).toEqual([]);
    bringUpToDate(world, pull, "c9d180fce66a543e672a213ca61c5c10f84de599");
    const after = await run(world);
    expect(after.writes).toHaveLength(2);
    expect(after.woke).toEqual([]);
  });

  // Runs 53086071949 and 53085374902: the merge GitHub made 26 seconds after the repair landed holds it.
  it.each([
    ["2026-12-31T19:58:21-08:00", 0],
    ["2026-12-31T20:05:08-08:00", 2],
  ])("reads from the time of its push, %s, whether its checks may start", async (at, starts) => {
    const { world } = recorded(Date.parse(at));
    world.now = TURN;
    expect((await run(world)).writes).toHaveLength(starts);
  });

  it("is not rerun once it failed, but handed over, and its note is read again", async () => {
    const { world, pull } = recorded();
    allow(world, pull.head.sha, iso(TURN));
    end(world, pull.head.sha, "success");
    const contributors = world.runs.find((each) => each.name === "contributors") as Run;
    Object.assign(contributors, { conclusion: "cancelled" });
    world.jobs[contributors.id] = [LINUX];
    const { writes, woke } = await run(world);
    expect(writes).toEqual([]);
    expect(woke).toEqual([
      HANDED,
      {
        workflow: "failed-checks.yml",
        ref: "refs/heads/main",
        inputs: { run: String(contributors.id), version: pull.head.sha },
      },
    ]);
    expect((await run(world)).woke).toEqual([]);
  });

  it.each([
    ["conflicts with main too", true, false],
    ["started on a click, with no review's pass", false, true],
  ])("is not rerun either when it %s", async (_which, reviewed, merges) => {
    const rerunsOf = async (pushed: number) => {
      const { world, pull } = recorded(pushed, reviewed);
      allow(world, pull.head.sha, iso(TURN));
      end(world, pull.head.sha, "failure", [LINUX]);
      if (!merges) mainMoves(pull, false);
      return (await run(world)).writes.length;
    };
    expect(await rerunsOf(PUSHED)).toBe(0);
    // The same version pushed after the repair has both its runs run again.
    expect(await rerunsOf(Date.parse("2026-12-31T20:05:08-08:00"))).toBe(2);
  });

  it("waits for the end of checks that already run, then gives its Mac run to nobody", async () => {
    const { world, pull } = recorded();
    allow(world, pull.head.sha, iso(TURN));
    const { writes, woke } = await run(world, {
      meanwhile: [
        () => {
          expect(world.runs.some((each) => each.display_title)).toBe(false);
          end(world, pull.head.sha, "success");
        },
      ],
    });
    expect(writes).toEqual([]);
    expect(woke).toEqual([HANDED]);
  });

  it("is left alone once every check of it passed", async () => {
    const { world, pull } = recorded();
    allow(world, pull.head.sha, iso(TURN), true);
    end(world, pull.head.sha, "success");
    const { writes, woke } = await run(world);
    expect([writes, woke]).toEqual([[], []]);
  });

  it("loses only its Mac run when it is an update of a version that passed on Macs", async () => {
    const { world, pull } = recorded();
    allow(world, pull.head.sha, iso(PASSED), true);
    end(world, pull.head.sha, "success");
    world.now = PASSED + HOUR;
    bringUpToDate(world, pull, "e".repeat(40));
    allow(world, pull.head.sha, iso(TURN));
    end(world, pull.head.sha, "success");
    const macs = waiting(world, pull.head.sha)[0] as Run;
    world.now = TURN + HOUR;
    const { writes, woke } = await run(world);
    expect(writes).toEqual([`delete ${macs.id}`]);
    expect(woke.map((each) => each.workflow)).toEqual(["failed-checks.yml"]);
  });

  it("is read once in a job that stays, however long it waits", async () => {
    const spent: number[] = [];
    for (const looks of [1, 2, 3]) {
      const { world } = recorded();
      addPull(world, 3407, "bob");
      say(world, 3407, passMark(world.pulls.at(-1)?.head.sha ?? ""));
      startEarlier(world, 60);
      spent.push((await run(world, { meanwhile: new Array(looks).fill(() => {}) })).reads);
    }
    const [first = 0, second = 0, third = 0] = spent;
    expect(third - second).toBe(second - first);
  });
});
