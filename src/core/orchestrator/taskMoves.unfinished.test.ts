import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { HERE } from "@shared/deviceNames";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { computerMoveHome, MINI, REAL_GIT_WAIT } from "../../../tests/helpers/computerMoveHome";
import { fakeCrewTimersEachTest } from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { git } from "../workspace/git";
import type { WorkspaceService as RealWorkspaceService } from "../workspace/workspaceService";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// INF-13309's finding 4, the captain's pick "Start a task now to build it": "A move that does not
// finish wakes your first mate, which answers on the card or message that asked for it." Keep
// the real-Git integration budget (docs/test-cohorts.md).
describe("a started task's move that does not finish (real git)", {
  timeout: 10_000,
}, () => {
  const { startedHere } = computerMoveHome();

  it("wakes the first mate once when a move asked on a card does not finish, naming that card", async () => {
    const h = await startedHere({ moveIn: "fail" });
    const record = h.tasks.get(h.taskId);
    expect(
      (
        await h.supervisor.moves.requestComputerMove(
          h.taskId,
          MINI,
          "firstmate",
          [],
          false,
          "card-move-meter",
        )
      ).ok,
    ).toBe(true);
    h.crewmate.finishPrompt();
    await vi.waitFor(
      () => expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined(),
      REAL_GIT_WAIT,
    );
    expect(h.tasks.get(h.taskId)).toMatchObject({ deviceId: null, worktreeDir: h.cwd });
    const told = h.opWakes.filter(({ wake }) => wake.facts.kind === "computer-move-unfinished");
    expect(told).toEqual([
      expect.objectContaining({
        origin: "agent",
        ref: h.taskId,
        wake: {
          facts: {
            kind: "computer-move-unfinished",
            task: { id: h.taskId, key: record?.key, title: "Fix the meter" },
            from: HERE.this,
            to: "Kun's Mac mini",
            reason: "the Mac mini's disk is full",
            by: "firstmate",
            card: "card-move-meter",
            at: expect.any(Number),
          },
        },
      }),
    ]);
    await h.supervisor.disposeAll();
  });
});

// Issue #3132's plan, section 5: a move keeps where it puts its copy here, so ending it removes that
// copy and never a path worked out from what Settings says by then. Keep the real-Git integration
// budget (docs/test-cohorts.md).
describe("ending a move into a chosen folder (real git)", { timeout: 10_000 }, () => {
  const { startedHere } = computerMoveHome();

  /** A task on the Mac mini, with a folder chosen here and the app stopped while its work moved here. */
  async function cutShort(copyMade: boolean) {
    const h = await startedHere();
    await h.supervisor.moves.requestComputerMove(h.taskId, MINI, "captain");
    h.crewmate.finishPrompt();
    await vi.waitFor(() => {
      expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
      expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined();
    }, REAL_GIT_WAIT);
    const workspace = h.realWorkspace as RealWorkspaceService;
    await h.copyPlaces.choose(realpathSync(scratchDir("infinitary-chosen-undo-")));
    const toDir = (await workspace.placeForMovingCopy(h.taskId, h.repo.path)) as string;
    if (copyMade)
      await workspace.createTaskWorktree(
        h.taskId,
        h.repo.path,
        undefined,
        undefined,
        h.branch,
        undefined,
        { target: toDir },
      );
    const tryUndo = async () => {
      h.tasks.placement.setComputerMove(h.taskId, {
        from: MINI,
        to: RUNS_ON_THIS_MAC,
        by: "captain",
        at: Date.now(),
        phase: "moving",
        toDir,
      });
      await h.supervisor.moves.driveComputerMoves();
    };
    const undo = async () => {
      await tryUndo();
      await vi.waitFor(
        () => expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined(),
        REAL_GIT_WAIT,
      );
      expect(h.tasks.get(h.taskId)?.deviceId).toBe(MINI);
    };
    return { ...h, toDir, tryUndo, undo };
  }

  /** Something of someone else's at `path`. */
  function foreign(path: string): string {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "theirs.txt"), "theirs\n");
    return join(path, "theirs.txt");
  }

  it("removes the copy it made, and leaves what is where the folder chosen since would put one", async () => {
    const h = await cutShort(true);
    expect(existsSync(h.toDir)).toBe(true);
    const since = realpathSync(scratchDir("infinitary-chosen-since-"));
    await h.copyPlaces.choose(since);
    const theirs = foreign(join(since, basename(h.repo.path), h.taskId));

    await h.undo();

    expect(existsSync(h.toDir)).toBe(false);
    expect(readFileSync(theirs, "utf8")).toBe("theirs\n");
    expect(await git(h.repo.path, ["branch", "--list", h.branch])).not.toBe("");
    await h.supervisor.disposeAll();
  });

  it("touches nothing and keeps the move while its copy cannot come home, then removes the copy", async () => {
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const h = await cutShort(true);
    const home = join(h.paths.worktreesDir, h.taskId);
    const theirs = foreign(home);

    await h.tryUndo();
    const kept = () =>
      said.mock.calls.some(([line]) => line === "[crew] a moved copy could not be removed yet:");
    await vi.waitFor(
      () => expect(kept() || !h.tasks.get(h.taskId)?.shape?.computer_move).toBe(true),
      REAL_GIT_WAIT,
    );

    expect(existsSync(theirs)).toBe(true);
    expect(kept()).toBe(true);
    expect(await h.copyPlaces.ownsCopy(h.toDir, h.taskId)).toBe(true);
    expect(h.tasks.get(h.taskId)?.shape?.computer_move).toMatchObject({
      phase: "undoing",
      toDir: h.toDir,
    });

    renameSync(home, `${home}-theirs`);
    await h.supervisor.moves.driveComputerMoves();
    await vi.waitFor(
      () => expect(h.tasks.get(h.taskId)?.shape?.computer_move).toBeUndefined(),
      REAL_GIT_WAIT,
    );
    expect(existsSync(h.toDir)).toBe(false);
    await h.supervisor.disposeAll();
  });

  it("keeps the move while its copy is home but git still names the old place, then removes the copy", async () => {
    const said = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const h = await cutShort(true);
    const home = join(h.paths.worktreesDir, h.taskId);
    const link = join(await git(h.toDir, ["rev-parse", "--absolute-git-dir"]), "gitdir");
    const before = readFileSync(link, "utf8");
    writeFileSync(join(h.toDir, "work.txt"), "work\n");
    chmodSync(link, 0o400);
    const move = () => h.tasks.get(h.taskId)?.shape?.computer_move;
    const timesKept = () =>
      said.mock.calls.filter(([line]) => line === "[crew] a moved copy could not be removed yet:")
        .length;

    await h.tryUndo();
    // The second try finds the copy home already, its links still stale.
    for (const tries of [1, 2]) {
      if (tries === 2) await h.supervisor.moves.driveComputerMoves();
      await vi.waitFor(() => expect(timesKept() >= tries || !move()).toBe(true), REAL_GIT_WAIT);
      expect(move()).toMatchObject({ phase: "undoing", toDir: h.toDir });
      expect(existsSync(h.toDir)).toBe(false);
      expect(readFileSync(join(home, "work.txt"), "utf8")).toBe("work\n");
      expect(readFileSync(link, "utf8")).toBe(before);
    }

    chmodSync(link, 0o600);
    await h.supervisor.moves.driveComputerMoves();
    await vi.waitFor(() => expect(move()).toBeUndefined(), REAL_GIT_WAIT);
    expect(existsSync(home)).toBe(false);
    await h.supervisor.disposeAll();
  });

  it("leaves what someone else put where its copy was to go", async () => {
    const h = await cutShort(false);
    const theirs = foreign(h.toDir);

    await h.undo();

    expect(readFileSync(theirs, "utf8")).toBe("theirs\n");
    await h.supervisor.disposeAll();
  });
});
