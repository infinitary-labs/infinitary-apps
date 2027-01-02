import { type BatchChange, repairTrialOf } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { failed, passed, REPO, running, setup } from "../../../tests/helpers/batchesHarness";

// Intent: batch #4073 sat ready for 51 minutes. Its first check failed at 8:00 PM and held it;
// two more failed at 8:09 and 8:31 PM and its checks ended at 8:55 PM, and each only updated the
// record. The ask: "When a held batch's checks end at the version it is held at, its repair's
// crewmate is woken once with every failed check and its repeats' results." "No check is weakened
// or skipped, and no batch is released by itself." The project and its host are
// `batchesHarness.ts`; who hears it is `ownBatches.checksEnd.test.ts`.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "fm/task-parser",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};
const EXPORT: BatchChange = {
  taskId: "t-export",
  branch: "fm/task-export",
  head: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  title: "feat(export): add a CSV export",
  body: "- A report exports as CSV.",
  at: 2_000,
};
/** The repair's own change, declared the held batch's fix and built on its held version. */
const FIX: BatchChange = {
  taskId: "t-fix",
  branch: "fm/task-fix",
  head: "3c2b1a0918f7e6d5c4b3a2918070f6e5d4c3b2a1",
  title: "fix(export): read dates through the parser's new form",
  body: "- The export reads dates as the parser now writes them.",
  at: 7_000,
};

/** The four checks of batch #4073 the night turned on, by the names its host gave them. */
const KIT = "Pull request · Worker environment kit on podman (Linux)";
const ENVIRONMENT =
  "Merge batch · Batch checks / Merge batch · Desktop checks / Merge batch · Environment checks (Linux; group 1/2)";
const JOURNEYS =
  "Merge batch · Batch checks / Merge batch · Linux journeys / Merge batch · App journeys (Linux; serial group 2/10)";
const REPEAT =
  "Merge batch · Batch checks / Merge batch · Desktop checks / Merge batch · Confirm failed Environment checks (Linux; group 1/2)";
const LAST = "Merge batch · Read the failures";

async function batchOf(...changes: BatchChange[]) {
  const home = setup();
  for (const change of changes) home.approve(change);
  await home.pass();
  const { head } = home.open();
  /** The host's next reading of the version the batch is held at. */
  const read = async (...checks: Parameters<typeof home.host.report>[0]) => {
    home.host.checks.set(head, checks);
    await home.pass();
  };
  return { home, head, read };
}

describe("the end of a held batch's checks", () => {
  it("is told once with every failed check and its repeat, as batch #4073's night went", async () => {
    const { home, head, read } = await batchOf(PARSER, EXPORT);
    const told = home.heard.checksEnded;
    // 8:00 PM: the first failure holds the batch while the rest still runs.
    await read(failed(KIT), running(ENVIRONMENT), running(JOURNEYS), running(LAST));
    expect(home.heard.held).toHaveLength(1);
    // 8:09 and 8:13 PM: another check fails, and its repeat passes.
    await read(failed(KIT), failed(ENVIRONMENT), running(JOURNEYS), running(LAST));
    await read(failed(KIT), failed(ENVIRONMENT), passed(REPEAT), running(JOURNEYS), running(LAST));
    // 8:16 and 8:18 PM: the repair runs the first one again, and it passes.
    await read(running(KIT), failed(ENVIRONMENT), passed(REPEAT), running(JOURNEYS), running(LAST));
    await read(passed(KIT), failed(ENVIRONMENT), passed(REPEAT), running(JOURNEYS), running(LAST));
    // 8:31 PM: a third fails.
    await read(passed(KIT), failed(ENVIRONMENT), passed(REPEAT), failed(JOURNEYS), running(LAST));
    expect(told).toEqual([]);
    // 8:55 PM: the last check ends.
    const ended = [
      passed(KIT),
      failed(ENVIRONMENT),
      passed(REPEAT),
      failed(JOURNEYS),
      passed(LAST),
    ];
    await read(...ended);
    expect(told).toEqual([
      {
        head,
        failed: [
          { name: ENVIRONMENT, also: [{ name: REPEAT, state: "success" }] },
          { name: JOURNEYS, also: [] },
        ],
        cancelled: [],
        recovered: [KIT],
      },
    ]);
    await read(...ended);
    await home.restart();
    await read(...ended);
    expect(told).toHaveLength(1);
    // Nothing released it: it waits for its repair's answer at the same version.
    expect(home.open()).toMatchObject({ head, hold: { reason: "checks", head } });
    expect(home.heard.held).toHaveLength(1);
    expect(home.host.merges).toEqual([]);
  });

  it("is told again when a check run again ends, whether or not a reading saw it run", async () => {
    const { home, read } = await batchOf(PARSER, EXPORT);
    const names = () =>
      home.heard.checksEnded.map(({ failed, recovered }) => [
        failed.map((check) => check.name),
        recovered,
      ]);
    await read(failed("unit-tests"), failed("lint"));
    expect(names()).toEqual([[["unit-tests", "lint"], []]]);
    await read(running("unit-tests"), failed("lint"));
    await read(failed("unit-tests"), failed("lint"));
    expect(names()).toHaveLength(2);
    // Run again between two readings, and passed.
    await read(passed("unit-tests"), failed("lint"));
    expect(names().slice(2)).toEqual([[["lint"], ["unit-tests"]]]);
  });

  it("waits for a whole reading, and a reading cut short later tells nothing twice", async () => {
    const { home, read } = await batchOf(PARSER, EXPORT);
    home.host.checksProblem = "GitHub could not provide all check runs: 502";
    await read(failed("unit-tests"));
    expect(home.heard.checksEnded).toEqual([]);
    home.host.checksProblem = undefined;
    await read(failed("unit-tests"), failed("lint"));
    expect(home.heard.checksEnded).toHaveLength(1);
    home.host.checksProblem = "GitHub could not provide all check runs: 502";
    await read(failed("unit-tests"));
    home.host.checksProblem = undefined;
    await read(failed("unit-tests"), failed("lint"));
    expect(home.heard.checksEnded).toHaveLength(1);
  });

  it("reaches a batch of one only for what ended after its crewmate heard the failure", async () => {
    const whole = await batchOf(PARSER);
    await whole.read(failed("unit-tests"), passed("lint"));
    expect(whole.home.heard.settled).toContainEqual([PARSER.taskId]);
    expect(whole.home.heard.checksEnded).toEqual([]);

    const later = await batchOf(PARSER);
    await later.read(failed("unit-tests"), running("lint"));
    await later.read(failed("unit-tests"), failed("lint"));
    expect(later.home.heard.checksEnded).toMatchObject([
      { failed: [{ name: "unit-tests" }, { name: "lint" }] },
    ]);
  });

  it("is told while the batch waits for a declared fix after a send-back", async () => {
    const { home, head, read } = await batchOf(PARSER, EXPORT);
    await read(failed("unit-tests"), running("lint"));
    const sent = await home.batches.answer(
      REPO,
      {
        action: "send-back",
        head,
        changes: [{ taskId: EXPORT.taskId, reason: "its export fails" }],
      },
      FIX.taskId,
      FIX.taskId,
    );
    expect(sent).toBeUndefined();
    await read(failed("unit-tests"), failed("lint"));
    await read(failed("unit-tests"), failed("lint"));
    expect(home.heard.checksEnded).toMatchObject([
      { head, awaits: true, failed: [{ name: "unit-tests" }, { name: "lint" }] },
    ]);
    expect(home.open()).toMatchObject({ head, hold: { head } });
  });

  it("is told for the early run with the declared fix, once after its first failure was", async () => {
    const { home, head, read } = await batchOf(PARSER, EXPORT);
    await read(failed("unit-tests"));
    home.heard.checksEnded.length = 0;
    home.builtOn.set(FIX.head, head);
    expect(await home.batches.declareFix(REPO, FIX.taskId, FIX.head)).toBeUndefined();
    await home.confirm(FIX);
    await home.pass();
    const trial = repairTrialOf(home.record())?.head as string;
    expect(trial).not.toBe(head);
    const readTrial = async (...checks: Parameters<typeof home.host.report>[0]) => {
      home.host.report(checks);
      await home.pass();
    };
    await readTrial(failed("unit-tests"), running("lint"));
    expect(home.heard.trialFailed).toHaveLength(1);
    expect(home.heard.checksEnded).toEqual([]);
    await readTrial(failed("unit-tests"), failed("lint"));
    await readTrial(failed("unit-tests"), failed("lint"));
    expect(home.heard.trialFailed).toHaveLength(1);
    expect(home.heard.checksEnded).toEqual([
      {
        head: trial,
        trial: FIX.taskId,
        failed: [
          { name: "unit-tests", also: [] },
          { name: "lint", also: [] },
        ],
        cancelled: [],
        recovered: [],
      },
    ]);
    expect(home.open()).toMatchObject({ head, hold: { head } });
  });
});
