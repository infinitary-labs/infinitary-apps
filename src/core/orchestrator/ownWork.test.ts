import { type BatchRecord, EMPTY_BATCH_RECORD } from "@shared/batches";
import { describe, expect, it, vi } from "vitest";
import { AT, host, run, write } from "../../../tests/helpers/combineHost";
import {
  approvalOf,
  branchOf,
  type Change,
  EXPORT,
  home,
  LEGEND,
  PARSER,
  REPO,
} from "../../../tests/helpers/ownBatchesHome";
import { insertTask } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { LEFT_OUT_WORDS } from "../batches/combine";
import { declared } from "../batches/repairSet";
import { appPathsFor } from "../paths";
import { WorkspaceService } from "../workspace/workspaceService";
import { offeredLines } from "./ownChangeLines";
import { dropClosedWork, offeredWork, offerWork } from "./ownWork";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts/own-work.md): each test offers a few versions on real git
// against a bare host.
vi.setConfig({ testTimeout: 30_000 });

// Intent: the ask, "At the offer, record the exact commit the version is built on, the changes
// under it, and its own work as one commit on that base, kept on a ref until the change lands or
// closes", and "Where the branch holds other work its base does not account for, or brings back
// work its parent dropped, refuse the offer and say what passes" (docs/forge.md, "A change's own
// work").

const PANEL = "src/panel.ts";

/** The app over a project on real git, and a crewmate's working copy of it. */
function project() {
  const at = host();
  run(at.home, "config", `url.${at.bare}.insteadOf`, "https://github.com/acme/meter.git");
  const app = home(undefined, { path: at.home, startsAt: AT });
  const { tasks, repos } = app;
  const owners = { tasks, repos };
  /** `change` pushed at a version of these files, started `from` a version and taking in `onto`. */
  const pushes = (
    change: Change,
    files: Record<string, string>,
    from = "origin/main",
    onto?: string,
  ): Change => {
    const pushed = pushesUnread(change, files, from, onto);
    seedDelivery(tasks, change.id, { mode: "direct-pr", headSha: pushed.head });
    return pushed;
  };
  /** As `pushes`, before the app reads the push: the task's record names no version of it. */
  const pushesUnread = (
    change: Change,
    files: Record<string, string>,
    from = "origin/main",
    onto?: string,
  ): Change => {
    run(at.work, "fetch", "--quiet", "origin");
    run(at.work, "checkout", "--quiet", "--detach", from);
    if (onto) run(at.work, "merge", "--quiet", "--no-edit", "-X", "theirs", onto);
    for (const [path, text] of Object.entries(files)) write(at.work, path, text);
    run(at.work, "add", "-A");
    run(at.work, "commit", "--quiet", "-m", `wip: write ${Object.keys(files).join(" and ")}`);
    run(at.work, "push", "--quiet", "--force", "origin", `HEAD:refs/heads/${branchOf(change)}`);
    const head = run(at.work, "rev-parse", "HEAD");
    if (!tasks.get(change.id))
      insertTask(tasks, {
        ...{ id: change.id, title: change.title, repoId: REPO, repoDir: at.home },
        branch: branchOf(change),
      });
    return { ...change, head };
  };
  const approves = (change: Change) =>
    seedDelivery(tasks, change.id, { mergeAuthorization: approvalOf(change) });
  const offers = ({ id, head }: Change) => offerWork(owners, id, head);
  const recorded = ({ id, head }: Change) => offeredWork(owners, tasks.get(id), head);
  const files = (commit: string) =>
    run(at.home, "diff", "--name-only", `${commit}^`, commit).split("\n");
  const refs = ({ id }: Change) =>
    run(at.home, "for-each-ref", "--format=%(refname)", `refs/infinitary/own/${id}/`)
      .split("\n")
      .filter(Boolean);
  const main = () => run(at.bare, "rev-parse", "main");
  return {
    at,
    app,
    tasks,
    repos,
    owners,
    pushes,
    pushesUnread,
    approves,
    offers,
    recorded,
    files,
    refs,
    main,
  };
}

describe("a change's own work, recorded at its offer", () => {
  it("names the default branch for a change of its own", async () => {
    const { pushes, offers, recorded, files, refs, main } = project();
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" });
    expect(await offers(panel)).toBeUndefined();
    const work = recorded(panel);
    expect(work).toMatchObject({ head: panel.head, base: main(), under: [] });
    expect(files(work?.commit as string)).toEqual([PANEL]);
    expect(refs(panel)).toEqual([`refs/infinitary/own/${panel.id}/${panel.head}/work`]);
  });

  it("names the approved change it is built on, and the merge card counts none of that one", async () => {
    const { at, repos, tasks, pushes, approves, offers, recorded, files } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(parser);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    expect(await offers(panel)).toBeUndefined();
    const work = recorded(panel);
    expect(work?.under).toEqual([{ taskId: parser.id, head: parser.head }]);
    expect(files(work?.commit as string)).toEqual([PANEL]);
    const workspace = new WorkspaceService(appPathsFor(at.work));
    const record = tasks.get(panel.id);
    if (!record) throw new Error("No task");
    expect(await offeredLines({ repos, workspace }, record, panel.head)).toMatchObject({
      added: 1,
      deleted: 0,
    });
  });

  it("names the open batch's version it was rebuilt on, with the changes that one carried", async () => {
    const { at, repos, pushes, approves, offers, recorded, files, main } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(parser);
    // The batch carries that change as a commit of its own.
    run(at.work, "checkout", "--quiet", "--detach", "origin/main");
    write(at.work, "src/parser.ts", "export const parse = Date.parse;\n");
    run(at.work, "commit", "--quiet", "-am", parser.title);
    run(at.work, "push", "--quiet", "origin", "HEAD:refs/heads/infinitary-batch/3e1f");
    const batch = run(at.work, "rev-parse", "HEAD");
    const member = { taskId: parser.id, branch: branchOf(parser), head: parser.head };
    const record: BatchRecord = {
      ...EMPTY_BATCH_RECORD,
      open: {
        ...{ branch: "infinitary-batch/3e1f", head: batch, base: main(), since: AT },
        members: [{ ...member, title: parser.title, body: "", at: 1, commit: batch }],
      },
    };
    repos.recordBatch(REPO, record);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, batch);
    expect(await offers(panel)).toBeUndefined();
    const work = recorded(panel);
    const carried = [{ taskId: parser.id, head: parser.head }];
    expect(work).toMatchObject({ on: { head: batch, members: carried }, under: carried });
    expect(files(work?.commit as string)).toEqual([PANEL]);

    // A fix of that batch goes in whole, so it leaves no work to another task's approval.
    const csv = pushes(EXPORT, { "src/export.ts": "export const csv = 1;\n" });
    approves(csv);
    const both = pushes(LEGEND, { [PANEL]: "export const p = 2;\n" }, batch, csv.head);
    expect(await offers(both)).toBeUndefined();
    const left = [{ taskId: csv.id, head: csv.head }];
    expect(recorded(both)?.approved).toEqual(expect.arrayContaining(left));
    repos.recordBatch(REPO, declared(record, LEGEND.id));
    expect(await offers(both)).toBeUndefined();
    expect(recorded(both)?.approved).toBeUndefined();
    expect(files(recorded(both)?.commit as string)).toEqual(["src/export.ts", PANEL]);
  });

  it("refuses a version that holds an open change nobody approved, until that one is", async () => {
    const { tasks, pushes, approves, offers, recorded, refs } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    const key = tasks.get(parser.id)?.key ?? "";
    expect(await offers(panel)).toBe(LEFT_OUT_WORDS.unapprovedWork(parser.head, key));
    expect(recorded(panel)).toBeUndefined();
    expect(refs(panel)).toEqual([]);
    approves(parser);
    expect(await offers(panel)).toBeUndefined();
    expect(recorded(panel)?.under).toEqual([{ taskId: parser.id, head: parser.head }]);
  });

  it("refuses pushed work of an open change whose record names no version of it yet", async () => {
    const { at, tasks, pushes, pushesUnread, approves, offers, recorded } = project();
    const first = pushesUnread(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    expect(tasks.changeFor(PARSER.id)?.versions ?? []).toEqual([]);
    const key = tasks.get(PARSER.id)?.key ?? "";
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, "origin/main", first.head);
    expect(await offers(panel)).toBe(LEFT_OUT_WORDS.unapprovedWork(first.head, key));
    expect(recorded(panel)).toBeUndefined();

    // Its branch moving on leaves the work this one took in there, also where the remote is away.
    pushesUnread(PARSER, { "src/zones.ts": "export const zones = [];\n" }, first.head);
    expect(await offers(panel)).toContain(first.head);
    run(at.home, "fetch", "--quiet", "origin", "+refs/heads/*:refs/remotes/origin/*");
    run(at.home, "config", "--unset-all", `url.${at.bare}.insteadOf`);
    run(at.home, "config", "url./nowhere.insteadOf", "https://github.com/acme/meter.git");
    expect(await offers(panel)).toContain(first.head);

    // An approval of a version that holds that work covers it.
    run(at.home, "config", "--unset-all", "url./nowhere.insteadOf");
    run(at.home, "config", `url.${at.bare}.insteadOf`, "https://github.com/acme/meter.git");
    const offered = pushes(PARSER, { "src/units.ts": "export const units = [];\n" }, first.head);
    approves(offered);
    expect(await offers(panel)).toBeUndefined();
    expect(recorded(panel)?.head).toBe(panel.head);
  });

  it("offers a change whose own earlier work another open change's pushed branch took in", async () => {
    const { pushes, pushesUnread, offers, recorded } = project();
    const draft = pushesUnread(LEGEND, { "src/axis.ts": "export const axis = 1;\n" });
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, draft.head);
    pushesUnread(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" }, panel.head);
    const next = pushes(LEGEND, { [PANEL]: "export const p = 2;\n" }, panel.head);
    expect(await offers(next)).toBeUndefined();
    expect(recorded(next)?.under).toEqual([]);
  });

  it("offers a change whose own unread work another open change's pushed branch merged", async () => {
    const { pushes, pushesUnread, offers, recorded } = project();
    const draft = pushesUnread(LEGEND, { "src/axis.ts": "export const axis = 1;\n" });
    const parser = pushesUnread(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    const zones = { "src/zones.ts": "export const zones = [];\n" };
    pushesUnread(PARSER, zones, parser.head, draft.head);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, draft.head);
    expect(await offers(panel)).toBeUndefined();
    expect(recorded(panel)?.under).toEqual([]);
  });

  it("refuses a newer version of an approved change that nobody approved, and passes over one it replaced", async () => {
    const { pushes, approves, offers, recorded } = project();
    const first = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(first);
    const second = pushes(PARSER, { "src/zones.ts": "export const zones = [];\n" }, first.head);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, second.head);
    expect(await offers(panel)).toContain(second.head);
    expect(recorded(panel)).toBeUndefined();
    approves(second);
    expect(await offers(panel)).toBeUndefined();
    // Written again from the default branch and approved there, over the version it replaced.
    const third = pushes(PARSER, { "src/parser.ts": "export const parse = Date.UTC;\n" });
    const over = pushes(LEGEND, { [PANEL]: "export const p = 2;\n" }, second.head, third.head);
    expect(await offers(over)).toContain(third.head);
    approves(third);
    expect(await offers(over)).toBeUndefined();
  });

  it("refuses a change whose approval ended", async () => {
    const { tasks, pushes, approves, offers } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(parser);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    seedDelivery(tasks, parser.id, {
      mergeAuthorization: { ...approvalOf(parser), status: "revoked" },
    });
    expect(await offers(panel)).toContain(parser.head);
  });

  it("records nothing while it cannot read whether the work under it is approved", async () => {
    const { tasks, pushes, offers, recorded } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    const at = vi.spyOn(tasks, "changesAt").mockImplementation(() => {
      throw new Error("The record cannot be read");
    });
    expect(await offers(panel)).toBeUndefined();
    expect(recorded(panel)).toBeUndefined();
    at.mockRestore();
    expect(await offers(panel)).toContain(parser.head);
  });

  it("counts work approved for another branch as the change's own, since only it brings that here", async () => {
    const { at, tasks, pushes, approves, offers, recorded, files } = project();
    insertTask(tasks, {
      ...{ id: PARSER.id, title: PARSER.title, repoId: REPO, repoDir: at.home },
      ...{ branch: branchOf(PARSER), shape: { kind: "implement", into: "release/2" } },
    });
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(parser);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    expect(await offers(panel)).toBeUndefined();
    expect(recorded(panel)?.under).toEqual([]);
    expect(files(recorded(panel)?.commit as string)).toEqual([PANEL, "src/parser.ts"]);
  });

  it("offers a pull request onto the branch of a change nobody approved yet", async () => {
    const { tasks, pushes, offers } = project();
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, parser.head);
    seedDelivery(tasks, panel.id, { prNumber: 7, prBase: branchOf(parser) });
    expect(await offers(panel)).toBeUndefined();
  });

  it("refuses a version that brings back work the change under it dropped", async () => {
    const { tasks, repos, pushes, approves, offers, recorded } = project();
    const old = pushes(PARSER, {
      "src/parser.ts": "export const parse = Date.parse;\n",
      "src/zones.ts": "export const zones = [];\n",
    });
    const parser = pushes(PARSER, { "src/parser.ts": "export const parse = Date.parse;\n" });
    approves(parser);
    const panel = pushes(LEGEND, { [PANEL]: "export const p = 1;\n" }, old.head, parser.head);
    vi.spyOn(tasks.graph, "startedOn").mockImplementation((record) => {
      const task = tasks.get(parser.id);
      return record && "id" in record && record.id === panel.id && task
        ? { task, branch: branchOf(parser), head: parser.head }
        : undefined;
    });
    const dropped = { version: old.head, files: ["src/zones.ts"] };
    expect(await offers(panel)).toBe(LEFT_OUT_WORDS.parentDropped(dropped, parser.head));
    expect(recorded(panel)).toBeUndefined();
    // A pull request of its own merges as its branch stands: only a batch takes changes apart.
    repos.configure(REPO, { delivery: "direct-pr" });
    expect(await offers(panel)).toBeUndefined();
  });

  it("keeps the version approved and the newest six, and lets them go once the task closes", async () => {
    const { tasks, owners, pushes, approves, offers, recorded, refs } = project();
    const stop = dropClosedWork(owners);
    const versions: Change[] = [];
    for (let version = 0; version < 8; version += 1) {
      const panel = pushes(EXPORT, { [PANEL]: `export const p = ${version};\n` });
      expect(await offers(panel)).toBeUndefined();
      if (version === 0) approves(panel);
      versions.push(panel);
    }
    const [approved, second, ...newest] = versions as [Change, Change, ...Change[]];
    expect(recorded(second)).toBeUndefined();
    for (const each of [approved, ...newest]) expect(recorded(each)?.head).toBe(each.head);
    expect(refs(approved)).toHaveLength(7);
    tasks.close(approved.id, { status: "dropped", reason: "cancelled", actor: "captain" });
    await vi.waitFor(() => expect(refs(approved)).toEqual([]));
    stop();
  });
});
