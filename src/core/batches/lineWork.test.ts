import { type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import type { OwnWork } from "@shared/ownWork";
import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { AT, change, host, PARSER, run } from "../../../tests/helpers/combineHost";
import type { Forge } from "../forge";
import type { BatchesOptions } from "./batches";
import { type Combined, combine, LEFT_OUT_WORDS } from "./combine";
import { batchCombineInput } from "./combineInput";
import { lineWork } from "./lineWork";
import { leftToApproval, ownWorkOf } from "./ownWork";
import { BatchRebuilds } from "./rebuild";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/own-work.md): a few combines on real git against a bare host.
vi.setConfig({ testTimeout: 30_000 });

// Intent: the ask, "A change in line at the update gets its record on the first pass; one that
// cannot is sent back with that reason" (docs/forge.md, "A change's own work").

const forgeFor = () => ({ defaultBranch: async () => "main" }) as unknown as Forge;

/** A home whose record an earlier build saved, and what its passes read and keep. */
function updated(
  repoDir: string,
  record: BatchRecord,
  standing: readonly string[] = [],
  tasks: Partial<BatchesOptions> = {},
) {
  const repo = { id: "repo-meter", name: "meter", path: repoDir } as RepoView;
  const kept: { taskId: string; work: OwnWork }[] = [];
  let saved = record;
  let reads = 0;
  const approvalStands = ({ head }: { head: string }) => standing.includes(head);
  const rebuilds = new BatchRebuilds({
    options: {
      ...{ now: () => AT, settle: () => {}, taskNote: () => {}, forgeFor },
      ownWork: async (input) => {
        reads += 1;
        return lineWork(input);
      },
      keepWork: ({ taskId }, _repo, work) => kept.push({ taskId, work }),
      ...tasks,
    },
    record: () => saved,
    save: (_id, next) => {
      saved = next;
      return next;
    },
    stillAt: () => true,
  });
  return {
    kept,
    reads: () => reads,
    line: () => saved.line,
    pass: () => rebuilds.markRebuilt(repo, saved),
    forms: async (): Promise<Combined> =>
      combine({
        ...(await batchCombineInput({ forgeFor, approvalStands }, repo, saved)),
        changes: saved.line,
        at: AT + 60_000,
      }),
  };
}

const EXPORT = {
  taskId: "task-export",
  title: "feat(export): add a CSV export",
  files: { "src/export.ts": "export const csv = 1;\n" },
  approvedAt: 2_000,
};

describe("a change in line when the app begins to record own work", () => {
  it("gets its record on the first pass, and one whose work cannot be told is left out with why", async () => {
    const at = host();
    const parser = change(at, PARSER);
    const gone = change(at, EXPORT);
    // An older batch version of the parser alone, and one the export has left since.
    const versionOf = async (changes: (typeof parser)[]) => {
      const made = await combine({ repoDir: at.home, defaultBranch: "main", changes, at: AT });
      run(at.work, "fetch", "--quiet", at.home, made.head);
      return { head: made.head, members: changes.map(({ taskId, head }) => ({ taskId, head })) };
    };
    const alone = await versionOf([parser]);
    const both = await versionOf([gone, parser]);
    const own = change(at, {
      taskId: "task-panel",
      title: "feat(panel): show the dates",
      files: { "src/panel.ts": "export const panel = 1;\n" },
      from: alone.head,
      approvedAt: 3_000,
    });
    run(at.work, "checkout", "--quiet", "-B", "mixed", both.head);
    run(at.work, "merge", "--quiet", "--no-edit", "-X", "theirs", alone.head);
    const mixed = change(at, {
      taskId: "task-legend",
      title: "feat(chart): add a legend",
      files: { "src/legend.ts": "export const legend = 1;\n" },
      from: run(at.work, "rev-parse", "HEAD"),
      approvedAt: 4_000,
    });
    const shown = [alone, both].map((version) => ({ ...version, at: AT }));
    const home = updated(at.home, {
      ...EMPTY_BATCH_RECORD,
      line: [parser, own, mixed],
      shownVersions: shown,
    });

    await home.pass();
    expect(home.line().map(({ taskId, work }) => [taskId, work?.under])).toEqual([
      ["task-parser", []],
      ["task-panel", [{ taskId: "task-parser", head: parser.head }]],
      ["task-legend", undefined],
    ]);
    expect(home.kept.map(({ taskId, work }) => [taskId, work.head])).toEqual([
      ["task-parser", parser.head],
      ["task-panel", own.head],
    ]);
    // Neither is worked out again on a later pass: only a new version answers the third.
    await home.pass();
    expect(home.reads()).toBe(3);

    const formed = await home.forms();
    expect(formed.members.map(({ taskId }) => taskId)).toEqual(["task-parser", "task-panel"]);
    expect(formed.leftOut.map(({ change: { taskId }, reason }) => [taskId, reason])).toEqual([
      ["task-legend", LEFT_OUT_WORDS.departedWork(both.head)],
    ]);
  });

  it("gets it from the version a batch merged while that task still closes", async () => {
    const at = host();
    const parser = change(at, PARSER);
    const panel = change(at, {
      ...{ taskId: "task-panel", title: "feat(panel): show the dates", approvedAt: 3_000 },
      ...{ files: { "src/panel.ts": "export const panel = 1;\n" }, from: parser.head },
    });
    run(at.work, "checkout", "--quiet", "-B", "landing", "origin/main");
    run(at.work, "merge", "--quiet", "--squash", parser.head);
    run(at.work, "commit", "--quiet", "-m", parser.title);
    run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    const { taskId, head } = parser;
    const sha = run(at.work, "rev-parse", "HEAD");
    const home = updated(
      at.home,
      {
        ...EMPTY_BATCH_RECORD,
        line: [{ ...panel, after: taskId }],
        receipts: [{ taskId, head, sha, at: AT }] as BatchRecord["receipts"],
      },
      [],
      { live: () => true, newestApproved: () => true },
    );
    await home.pass();
    const work = home.line()[0]?.work;
    expect(run(at.home, "diff", "--name-only", `${work?.commit}^`, work?.commit ?? "")).toBe(
      "src/panel.ts",
    );
  });

  it("is read again while its branch cannot be read", async () => {
    const at = host();
    const parser = change(at, PARSER);
    const home = updated(at.home, { ...EMPTY_BATCH_RECORD, line: [parser] });
    const address = run(at.home, "remote", "get-url", "origin");
    run(at.home, "remote", "set-url", "origin", `${address}-away`);
    await home.pass();
    expect(home.line()[0]?.work).toBeUndefined();
    run(at.home, "remote", "set-url", "origin", address);
    await home.pass();
    expect(home.line()[0]?.work?.head).toBe(parser.head);
  });
});

// Intent: the goal's "no batch carries work nobody approved", for work a change's record left to
// another task's own approval.
describe("the work of other tasks under a change in line", () => {
  const PANEL_FILE = { "src/panel.ts": "export const panel = 1;\n" };
  const named = ({ taskId, head }: { taskId: string; head: string }) => ({ taskId, head });

  /** A change that took in two approved changes on separate lines, with its offer's record. */
  async function onTwo() {
    const at = host();
    const parser = change(at, PARSER);
    const gone = change(at, EXPORT);
    run(at.work, "checkout", "--quiet", "-B", "both", parser.head);
    run(at.work, "merge", "--quiet", "--no-edit", gone.head);
    const from = run(at.work, "rev-parse", "HEAD");
    const plain = change(at, {
      ...{ taskId: "task-panel", title: "feat(panel): show the dates", approvedAt: 3_000 },
      ...{ files: PANEL_FILE, from },
    });
    run(at.home, "fetch", "--quiet", "origin");
    const { work } = await ownWorkOf({
      ...{ repoDir: at.home, taskId: plain.taskId, head: plain.head, main: "origin/main" },
      ...{ versions: [], approved: [named(parser), named(gone)], stands: () => true },
    });
    expect(work.approved).toHaveLength(2);
    return { at, parser, gone, plain, panel: { ...plain, work } };
  }
  const files = (at: { home: string }, head: string) =>
    run(at.home, "diff", "--name-only", "origin/main", head).split("\n");

  it("leaves the change out once an approval it was offered with ended", async () => {
    const { at, parser, gone, panel } = await onTwo();
    const line = [parser, panel];
    const ended = updated(at.home, { ...EMPTY_BATCH_RECORD, line });
    const formed = await ended.forms();
    expect(files(at, formed.head)).toEqual(["src/parser.ts"]);
    expect(formed.leftOut.map(({ change: { taskId }, reason }) => [taskId, reason])).toEqual([
      [panel.taskId, LEFT_OUT_WORDS.endedWork(gone.head)],
    ]);
    // The same where the record says nothing of the version it is read from now.
    const lost = { ...panel, work: { ...panel.work, commit: "0".repeat(40) } };
    const again = await updated(at.home, { ...EMPTY_BATCH_RECORD, line: [parser, lost] }).forms();
    expect(files(at, again.head)).toEqual(["src/parser.ts"]);
    expect(again.leftOut.map(({ reason }) => reason)).toEqual([
      LEFT_OUT_WORDS.endedWork(gone.head),
    ]);
  });

  it("waits for one whose approval stands, in line or not yet, and goes in once both are ahead", async () => {
    const { at, parser, gone, panel } = await onTwo();
    const forms = (line: (typeof panel)[]) =>
      updated(at.home, { ...EMPTY_BATCH_RECORD, line }, [parser.head, gone.head]).forms();
    for (const line of [
      [parser, panel],
      [parser, panel, gone],
    ]) {
      const waits = await forms(line as (typeof panel)[]);
      expect(waits.waiting?.map(({ taskId }) => taskId)).toEqual([panel.taskId]);
      expect(waits.members.map(({ taskId }) => taskId)).not.toContain(panel.taskId);
      expect(waits.leftOut).toEqual([]);
    }
    const formed = await forms([parser, gone, panel] as (typeof panel)[]);
    expect(formed.members.map(({ taskId }) => taskId)).toContain(panel.taskId);
  });

  it("goes in with the change it was built on once that one holds the version whose approval moved on", async () => {
    const at = host();
    const parser = change(at, PARSER);
    const csv = change(at, { ...EXPORT, from: parser.head });
    const panel = change(at, {
      ...{ taskId: "task-panel", title: "feat(panel): show the dates", approvedAt: 3_000 },
      ...{ files: PANEL_FILE, from: csv.head },
    });
    run(at.home, "fetch", "--quiet", "origin");
    const { work } = await ownWorkOf({
      ...{ repoDir: at.home, taskId: panel.taskId, head: panel.head, main: "origin/main" },
      ...{ versions: [], approved: [named(parser), named(csv)], stands: () => true },
    });
    const on = (head: string) =>
      leftToApproval(at.home, work, undefined, (each) => each.head === head);
    expect(await on(csv.head)).toBeUndefined();
    expect(await on(parser.head)).toMatchObject(named(csv));
    expect(await leftToApproval(at.home, work, named(csv), () => false)).toBeUndefined();
  });

  it("goes in once the work under it merged and a newer version of that task merged after it", async () => {
    const { at, parser, gone, panel } = await onTwo();
    const newer = change(at, { ...EXPORT, files: { "src/export.ts": "2\n" }, from: gone.head });
    run(at.home, "fetch", "--quiet", "origin");
    const merges = (head: string) =>
      leftToApproval(
        at.home,
        panel.work,
        undefined,
        (each) => each.head === parser.head,
        (taskId) => (taskId === gone.taskId ? head : undefined),
      );
    expect(await merges(newer.head)).toBeUndefined();
    expect(await merges(parser.head)).toMatchObject(named(gone));
    // A version that is not in this folder says nothing.
    expect(await merges(`${"0".repeat(39)}1`)).toMatchObject(named(gone));
  });

  it("is read again for another batch version without that work, as its offer left it", async () => {
    const { at, parser, gone, panel } = await onTwo();
    const mark = { head: parser.head, members: [named(parser)] };
    const home = updated(at.home, {
      ...EMPTY_BATCH_RECORD,
      line: [parser, gone, { ...panel, onBatch: mark }],
      shownVersions: [{ ...mark, at: AT }],
    });
    await home.pass();
    const read = home.kept.find(({ taskId }) => taskId === panel.taskId)?.work;
    expect(read?.on?.head).toBe(parser.head);
    expect(run(at.home, "diff", "--name-only", `${read?.commit}^`, read?.commit ?? "")).toBe(
      "src/panel.ts",
    );
  });
});
