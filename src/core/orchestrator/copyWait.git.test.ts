/**
 * A task whose copy in a folder the person chose is not in its place, on real
 * git. Issue #3132: before every step the app takes in such a folder it
 * checks that what is there still is the task's copy. So a conversation is
 * not opened, does not go on, by itself or for the app, and reads and packs
 * nothing in what stands there instead; its words wait, and it goes on once
 * its copy is back.
 */

import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { englishOf, said } from "@shared/i18n/said";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computerMoveHome, MINI } from "../../../tests/helpers/computerMoveHome";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  type SetupExtras,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { sha256 } from "../knowledge/sources";
import { KnowledgeStore } from "../storage/knowledgeStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { CopyPlaces } from "../workspace/copyPlaces";
import { git } from "../workspace/git";
import type { WorkspaceService as RealWorkspaceService } from "../workspace/workspaceService";
import { ChangeContext, type ChangeDeliveryOptions } from "./changeContext";
import { createChangeDelivery } from "./changeDelivery";
import { otherCheckedOutBranch, recordLocalTip, recordUnpushed } from "./checkedOutHead";
import { ownWork } from "./reviewCopy";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("../workspace/gitProcess", async (importOriginal) =>
  (await import("../../../tests/helpers/trackedGit")).trackedGitProcess(importOriginal),
);

fakeCrewTimersEachTest();
beforeEach(() => {
  vi.useRealTimers();
});

// Real git on a loaded computer: polled, so a slow host never reads as a failure.
const WAIT = { timeout: 20_000, interval: 25 };

type Places = { copyPlaces: CopyPlaces; tasks: TaskService };

const chosenFolder = async ({ copyPlaces }: Pick<Places, "copyPlaces">) => {
  const folder = realpathSync(scratchDir("infinitary-chosen-wait-"));
  await copyPlaces.choose(folder);
  return folder;
};

/** What can become of a task's copy while no turn of it runs, each undone by `back`. */
const TAKEN = ["another tool's worktree in its place", "nothing in its place"] as const;

/** The task's copy taken out of its place, and put back. */
async function copyOf({ tasks }: Pick<Places, "tasks">, taskId: string) {
  const { worktreeDir: cwd, repoDir } = tasks.get(taskId) ?? { worktreeDir: "", repoDir: "" };
  const beside = scratchDir("infinitary-other-tool-");
  const [aside, theirs] = [join(beside, "aside"), join(beside, "theirs")];
  await git(repoDir, ["worktree", "add", "--quiet", "-b", "other-tool", theirs]);
  writeFileSync(join(theirs, "draft.txt"), "only here\n");
  const entry = readFileSync(join(theirs, ".git"), "utf8").trim().slice("gitdir: ".length);
  return {
    cwd,
    take(what: (typeof TAKEN)[number]) {
      renameSync(cwd, aside);
      if (what === "nothing in its place") return;
      renameSync(theirs, cwd);
      writeFileSync(join(entry, "gitdir"), `${join(cwd, ".git")}\n`);
    },
    back() {
      if (existsSync(cwd)) renameSync(cwd, theirs);
      renameSync(aside, cwd);
    },
    /** The other tool's file, wherever its worktree is now. */
    theirs: () => readFileSync(join(existsSync(theirs) ? theirs : cwd, "draft.txt"), "utf8"),
  };
}

const notThere = (path: string) => englishOf(said("projectsCopiesNotThere", { path }));

/** A task at rest after its first turn, with its copy in a chosen folder. */
async function atRest(extras: SetupExtras = {}) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { realWorkspace: true, ...extras });
  const folder = await chosenFolder(h);
  const { taskId } = await h.supervisor.intake.commission({
    title: "Tidy the meter test",
    intent: intentOf("go"),
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1), WAIT);
  crewmate.finishPrompt();
  await vi.waitFor(() => expect(h.tasks.get(taskId)?.activity).toBe("idle"), WAIT);
  const copy = await copyOf(h, taskId);
  expect(dirname(dirname(copy.cwd))).toBe(folder);
  const saidNotThere = () =>
    h.tasks.timeline(taskId).filter((event) => event.text === notThere(copy.cwd));
  return { ...h, crewmate, taskId, copy, saidNotThere };
}

describe("a task whose copy is not in its place", { timeout: 30_000 }, () => {
  it.each(TAKEN)(
    "%s after the app starts again: opens nothing, and goes on there once it is back",
    async (what) => {
      const { copy, taskId, saidNotThere, ...h } = await atRest();
      await h.supervisor.disposeAll();
      copy.take(what);
      const next = fakeCrewmate();
      const open = vi.fn(async (_spec: { cwd: string }) => next);
      const later = reboot({ ...h, workspace: h.realWorkspace as RealWorkspaceService }, open);

      await later.steer.steerCrewmate(taskId, "carry on with the meter");
      await later.watch.sweepTaskLane(taskId, Date.now());
      await later.watch.sweepTaskLane(taskId, Date.now());

      expect(open).not.toHaveBeenCalled();
      expect(saidNotThere()).toHaveLength(1);
      expect(copy.theirs()).toBe("only here\n");

      copy.back();
      await later.watch.sweepTaskLane(taskId, Date.now());
      await vi.waitFor(() => expect(next.promptCalls).toHaveLength(1), WAIT);
      expect(open.mock.calls.map(([spec]) => spec.cwd)).toEqual([copy.cwd]);
      expect(next.promptCalls[0]).toContain("carry on with the meter");
      await later.disposeAll();
    },
  );

  it.each(TAKEN)(
    "%s between two turns: hands the open conversation nothing, and goes on there once it is back",
    async (what) => {
      const next = fakeCrewmate();
      const { supervisor, tasks, copy, crewmate, taskId, saidNotThere, sessionSpecs } =
        await atRest({ crewmates: [next] });
      copy.take(what);

      await supervisor.steer.steerCrewmate(taskId, "carry on with the meter");
      await vi.waitFor(() => expect(saidNotThere()).toHaveLength(1), WAIT);
      await supervisor.watch.sweepTaskLane(taskId, Date.now());
      await supervisor.watch.sweepTaskLane(taskId, Date.now());

      expect(crewmate.promptCalls).toHaveLength(1);
      expect(sessionSpecs).toHaveLength(1);
      expect(saidNotThere()).toHaveLength(1);
      expect(copy.theirs()).toBe("only here\n");

      copy.back();
      await supervisor.watch.sweepTaskLane(taskId, Date.now());
      await vi.waitFor(() => expect(next.promptCalls).toHaveLength(1), WAIT);
      expect(sessionSpecs[1]?.cwd).toBe(copy.cwd);
      expect(next.promptCalls[0]).toContain("carry on with the meter");

      // Taken away again after it went on, it is said again.
      next.finishPrompt();
      await vi.waitFor(() => expect(tasks.get(taskId)?.activity).toBe("idle"), WAIT);
      copy.take(what);
      await supervisor.steer.steerCrewmate(taskId, "and then the gauge");
      await vi.waitFor(() => expect(saidNotThere()).toHaveLength(2), WAIT);
      expect(next.promptCalls).toHaveLength(1);
      await supervisor.disposeAll();
    },
  );

  // What the client does with the answer runs on the real one (claudeSession.integration.test.ts).
  it.each(TAKEN)("%s: refuses a turn the open conversation starts by itself", async (what) => {
    const { supervisor, copy, sessionSpecs } = await atRest();
    const refusal = () => sessionSpecs[0]?.refuseOwnTurn?.();

    copy.take(what);
    expect(await refusal()).toBe(notThere(copy.cwd));

    copy.back();
    expect(await refusal()).toBeUndefined();
    await supervisor.disposeAll();
  });

  it("goes on in a copy from before the folder was chosen", async () => {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate, { realWorkspace: true });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Tidy the meter test",
      intent: intentOf("go"),
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1), WAIT);
    crewmate.finishPrompt();
    await vi.waitFor(() => expect(h.tasks.get(taskId)?.activity).toBe("idle"), WAIT);
    await chosenFolder(h);

    await h.supervisor.steer.steerCrewmate(taskId, "carry on with the meter");

    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2), WAIT);
    await h.supervisor.disposeAll();
  });

  // A source kept before project files stayed with the project still names one (docs/knowledge.md).
  it("checks no kept source against another tool's file while a turn runs", async () => {
    const store = KnowledgeStore.inMemory();
    const { supervisor, tasks, copy, crewmate, taskId, sessionSpecs } = await atRest({
      knowledge: (repos) =>
        new KnowledgeService({
          store,
          projects: { get: (id) => repos.get(id), list: () => repos.list() },
        }),
    });
    store.insertSource({
      id: "s-file01",
      scope: "captain",
      kind: "file",
      origin: {
        kind: "file",
        project: tasks.get(taskId)?.repoId ?? "",
        path: "draft.txt",
        startLine: 1,
        endLine: 1,
        commit: null,
        dirty: true,
        fileDigest: sha256("only here\n"),
      },
      text: "only here",
      digest: sha256("only here"),
      actor: `task:${taskId}`,
      capturedAt: 1_700_000_000_000,
    });
    await supervisor.steer.steerCrewmate(taskId, "carry on with the meter");
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(2), WAIT);
    const read = async () =>
      JSON.stringify(
        await sessionSpecs[0]?.tools
          .find((tool) => tool.name === "knowledge")
          ?.run({ action: "get", ids: ["s-file01"] }, new AbortController().signal),
      );
    expect(await read()).toContain("draft.txt is gone");

    copy.take("another tool's worktree in its place");

    await expect(read()).rejects.toThrow(notThere(copy.cwd));
    copy.back();
    crewmate.finishPrompt();
    await supervisor.disposeAll();
  });
});

/**
 * The task's version while another tool's worktree of the same project, with
 * a commit of its own checked out, stands where its copy was: git answers for
 * it as it does for the copy. A review, a proof, a story or a merge that took
 * that commit for the task's would approve work the task never did.
 */
describe("the version of a task whose copy is not in its place", { timeout: 30_000 }, () => {
  const commit = async (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), `${file}\n`);
    await git(cwd, ["add", "--", file]);
    await git(cwd, [
      ...["-c", "user.name=T", "-c", "user.email=t@l"],
      ...["commit", "--quiet", "-m", file, "--", file],
    ]);
    return git(cwd, ["rev-parse", "HEAD"]);
  };

  /** A task that committed on its branch past the version it pushed, at rest. */
  async function committed() {
    const h = await atRest();
    const { tasks, repos, supervisor, taskId, copy } = h;
    const workspace = h.realWorkspace as RealWorkspaceService;
    const pushed = await git(copy.cwd, ["rev-parse", "HEAD"]);
    const own = await commit(copy.cwd, "meter.txt");
    tasks.delivery.recordChangeEvidence(taskId, { headSha: pushed });
    const options: ChangeDeliveryOptions = {
      tasks,
      repos,
      forgeFor: () => {
        throw new Error("No forge is read here.");
      },
      workspace,
    };
    const record = () => tasks.get(taskId) as TaskRecord;
    const { publication } = createChangeDelivery(options);
    /** What each owner takes for the task's version, or the branch it is on. */
    const read = {
      "a review": async () => (await supervisor["reviews"].reviewFacts(record())).headSha,
      "a proof": () => supervisor.reportIntake.validationHead(record()),
      "a story": () => publication.presentationHead(taskId),
      "a story's branch": () => publication.presentationBranch(taskId),
      "the branch handed to a successor": () => otherCheckedOutBranch({ workspace }, record()),
      "the held batch's fix": () => new ChangeContext(options).ownCommit(record()),
      "the saved tip": async () => {
        await recordLocalTip({ tasks, workspace }, taskId, Date.now());
        return record().delivery?.localTip?.head;
      },
      "the commits never pushed": async () => {
        await recordUnpushed(tasks, taskId, { workspace });
        return record().delivery?.unpushed?.head;
      },
      "the work a close holds": async () => {
        const started = { ...record(), shape: { built_on: { head: pushed } } } as TaskRecord;
        const all = { dirty: false, unlandedCommits: 5 };
        return (await ownWork(started, all, { workspace })).unlandedCommits;
      },
    };
    return { ...h, own, branch: record().branch, read };
  }

  it("never is what another tool has checked out there", async () => {
    const { supervisor, copy, own, branch, read } = await committed();
    const all = async () =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(read).map(async ([name, ask]) => [
            name,
            await ask().catch((caught: Error) => caught.message),
          ]),
        ),
      );
    expect(await all()).toEqual({
      "a review": own,
      "a proof": own,
      "a story": own,
      "a story's branch": branch,
      "the branch handed to a successor": undefined,
      "the held batch's fix": own,
      "the saved tip": own,
      "the commits never pushed": own,
      "the work a close holds": 1,
    });

    copy.take("another tool's worktree in its place");
    const theirs = await commit(copy.cwd, "theirs.txt");

    expect(theirs).not.toBe(own);
    expect(await all()).toEqual({
      // The task's own branch still names its version.
      "a review": own,
      "a proof": own,
      "a story": "The current code version is unavailable.",
      "a story's branch": undefined,
      "the branch handed to a successor": undefined,
      "the held batch's fix": undefined,
      "the saved tip": own,
      "the commits never pushed": own,
      // Nothing says how much of it is the task's, so it holds the whole.
      "the work a close holds": 5,
    });
    await supervisor.disposeAll();
  });

  // The held batch's fix is read only on the task's own branch, which another worktree can have too.
  it("binds nothing as the held batch's fix from another tool's worktree on the task's branch", async () => {
    const { supervisor, copy, branch, read } = await committed();
    copy.take("another tool's worktree in its place");
    await git(copy.cwd, ["clean", "--quiet", "-f"]);
    await git(copy.cwd, ["checkout", "--quiet", "--ignore-other-worktrees", branch]);

    expect(await read["the held batch's fix"]()).toBeUndefined();
    await supervisor.disposeAll();
  });

  // A damaged repository, first without the version the task started on and pushed, then without
  // the commit checked out: git cannot say what lies past that version.
  it("keeps its last reading, and holds the whole of its work at a close, while git cannot compare", async () => {
    const { supervisor, tasks, taskId, copy, own, read } = await committed();
    expect(await read["the commits never pushed"]()).toBe(own);
    const started = await git(copy.cwd, ["rev-parse", "HEAD^"]);
    const objects = join(tasks.get(taskId)?.repoDir ?? "", ".git", "objects");
    for (const commit of [started, own]) {
      const object = join(objects, commit.slice(0, 2), commit.slice(2));
      renameSync(object, `${object}-lost`);
      expect(await read["the commits never pushed"]()).toBe(own);
      expect(await read["the work a close holds"]()).toBe(5);
      renameSync(`${object}-lost`, object);
    }
    await supervisor.disposeAll();
  });
});

describe("a move of a task whose copy is not in its place", { timeout: 30_000 }, () => {
  const { startedHere } = computerMoveHome();

  it("packs nothing of what stands there, says why, and moves the task's own work once it is back", async () => {
    const h = await startedHere({ chosen: realpathSync(scratchDir("infinitary-chosen-pack-")) });
    const copy = await copyOf(h, h.taskId);
    expect((await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain")).ok).toBe(true);
    copy.take("another tool's worktree in its place");
    h.crewmate.finishPrompt();

    await vi.waitFor(
      () =>
        expect(h.tasks.get(h.taskId)?.shape?.computer_move?.problem).toContain(notThere(copy.cwd)),
      WAIT,
    );
    expect(h.moveIn).not.toHaveBeenCalled();
    expect(copy.theirs()).toBe("only here\n");

    copy.back();
    // Asked at every look, as the app's tick does: one asked while the first try still ends is passed over.
    await vi.waitFor(async () => {
      await h.supervisor.moves.driveComputerMoves();
      expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
    }, WAIT);
    expect(readFileSync(join(h.there, "work", "notes.md"), "utf8")).toBe("untracked notes\n");
    expect(existsSync(join(h.there, "work", "draft.txt"))).toBe(false);
    await h.supervisor.disposeAll();
  });
});
