import { type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import {
  recordedVersions,
  tipVersion,
  withBatchVersions,
  withShownVersion,
} from "./branchVersions";
import { pruned } from "./line";

// Intent: a bug being fixed: the record never named the versions of the waiting batch a crewmate
// can build on, so a batch committed another waiting change's work under the change built on one.
// This file owns how long the record names each and says what it carried
// (docs/saved-data/waiting-batch-tip.md); `practice.shownTip.bounded.test.ts` owns what a batch
// then commits.

const DAY = 24 * 60 * 60 * 1000;
const sha = (n: number) => n.toString(16).padStart(40, "0");
const LEGEND = { taskId: "task-legend", head: sha(0xa1) };
const FIX = { taskId: "task-fix", head: sha(0xa2) };
const shows = (record: BatchRecord, head: string, at: number, members = [LEGEND, FIX]) =>
  withBatchVersions(record, withShownVersion(record, { head, members }, at), at);
const said = (record: BatchRecord, head: string) =>
  recordedVersions(record).find((version) => version.head === head)?.members;

describe("the waiting batch's versions the record names", () => {
  it("say what they carried for the newest twenty tips, and only their name before those", () => {
    let record: BatchRecord = EMPTY_BATCH_RECORD;
    for (let tip = 1; tip <= 21; tip++) record = shows(record, sha(tip), tip);
    expect(said(record, sha(1))).toEqual([]);
    for (let tip = 2; tip <= 21; tip++) expect(said(record, sha(tip))).toEqual([LEGEND, FIX]);
  });

  it("stay for fourteen days after each showed", () => {
    const record = shows(EMPTY_BATCH_RECORD, sha(1), 0);
    const kept = withBatchVersions(record, record, 14 * DAY);
    expect(said(kept, sha(1))).toEqual([LEGEND, FIX]);
    expect(withBatchVersions(kept, kept, 14 * DAY + 1).shownVersions).toBeUndefined();
  });

  it("stay when a step that began before one showed saves the record it read", () => {
    const before = shows(EMPTY_BATCH_RECORD, sha(1), 1);
    const after = shows(before, sha(2), 2);
    const saved = withBatchVersions(after, { ...before, paused: { at: 3 } } as BatchRecord, 3);
    expect(said(saved, sha(2))).toEqual([LEGEND, FIX]);
  });

  it("include one a crewmate was told once its task closed, whatever tips showed since", () => {
    const told: BatchRecord = {
      ...EMPTY_BATCH_RECORD,
      rebuilds: [
        {
          taskId: "task-neighbour",
          head: sha(0xb2),
          on: sha(2),
          branch: "refs/heads/infinitary/practice/1",
          members: [LEGEND, FIX],
          at: 1,
          practice: true,
          earlier: [{ on: sha(1), members: [LEGEND] }],
        },
      ],
    };
    let record = withBatchVersions(
      told,
      pruned(told, () => false),
      1,
    );
    expect(record.rebuilds ?? []).toEqual([]);
    for (let tip = 1; tip <= 21; tip++) record = shows(record, sha(0x100 + tip), 1 + tip);
    expect(said(record, sha(1))).toEqual([LEGEND]);
    expect(said(record, sha(2))).toEqual([LEGEND, FIX]);
  });

  it("carry what the version beneath carried, and none where the record cannot say it", () => {
    const record = shows(shows(EMPTY_BATCH_RECORD, sha(1), 1, [LEGEND]), sha(2), 2, []);
    const on = (onto: string) => tipVersion(record, { onto, head: sha(3), members: [FIX] }).members;
    expect(on(sha(1))).toEqual([LEGEND, FIX]);
    expect(on(sha(2))).toEqual([]);
    expect(on(sha(9))).toEqual([FIX]);
  });

  it("are saved for a project whose batches hold nothing else", () => {
    const db = freshDatabase();
    const id = "repo-meter";
    seedProject(db, { id, name: "meter", path: "/projects/meter", delivery: "queue-pr" });
    new RepoRegistry(db, "/projects").recordBatch(id, shows(EMPTY_BATCH_RECORD, sha(1), 1));
    const read = new RepoRegistry(db, "/projects").get(id)?.batch;
    expect(read && said(read, sha(1))).toEqual([LEGEND, FIX]);
    db.close();
  });
});
