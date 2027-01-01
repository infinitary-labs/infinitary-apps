import { cpSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SaidError } from "@shared/i18n/saidError";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import decisions from "../../../tests/proofs/task-copy-ownership/cases.generated.json";
import { appPathsFor } from "../paths";
import { git } from "./git";
import { markCopy } from "./ownCopy";
import { defaultTaskBranch } from "./taskBranches";
import { copyMarkFor } from "./workspaceRefs";
import { WorkspaceService } from "./workspaceService";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const task = "meter-adjustment";
const edit = "Use the current reading before applying the offset.\n";

it("refuses the same branch of another project at the task’s startup path (#3589)", async () => {
  const { workspace, paths } = await service({ pool: false });
  const other = (await service({ pool: false })).paths.defaultWorkspaceDir;
  const cwd = join(paths.worktreesDir, task);
  await git(other, ["worktree", "add", "-b", defaultTaskBranch(task), cwd]);
  const file = join(cwd, "meter-notes.txt");
  writeFileSync(file, edit);

  const outcome = await workspace.createTaskWorktree(task).then(
    () => "start",
    (error: unknown) => {
      if (!(error instanceof SaidError)) throw error;
      return "refuse";
    },
  );
  expect(outcome).toBe(decisions.foreign);
  expect(readFileSync(file, "utf8")).toBe(edit);
  expect(await git(cwd, ["for-each-ref", copyMarkFor(task)])).toBe("");
});

it.each(["legacy", "wrongMark"] as const)(
  "starts only the intended project’s own copy: %s",
  async (kind) => {
    const { workspace, paths } = await service({ pool: false });
    const cwd = join(paths.worktreesDir, task);
    await git(paths.defaultWorkspaceDir, ["worktree", "add", "-b", defaultTaskBranch(task), cwd]);
    if (kind === "wrongMark") await markCopy(cwd, "meter-inventory");
    const file = join(cwd, "meter-notes.txt");
    writeFileSync(file, edit);
    const outcome = await workspace.createTaskWorktree(task).then(
      () => "start",
      (error: unknown) => {
        if (!(error instanceof SaidError)) throw error;
        return "refuse";
      },
    );
    expect(outcome).toBe(decisions[kind]);
    expect(readFileSync(file, "utf8")).toBe(edit);
  },
);

it.each(["external project", "project inside the moved data", "old data still there"] as const)(
  "reconnects only a verified unfinished start after a data move: %s",
  async (kind) => {
    const original = await service({ pool: false });
    const inside = kind === "project inside the moved data";
    const project = inside
      ? original.paths.defaultWorkspaceDir
      : (await service({ pool: false })).paths.defaultWorkspaceDir;
    const copy = await original.workspace.createTaskWorktree(task, project);
    const entry = await git(copy.cwd, ["rev-parse", "--absolute-git-dir"]);
    const mark = await git(copy.cwd, ["rev-parse", copyMarkFor(task)]);
    writeFileSync(join(copy.cwd, "meter-notes.txt"), edit);
    await git(copy.cwd, ["add", "meter-notes.txt"]);
    const moved = appPathsFor(join(scratchDir("meter-data-"), "moved"));
    if (kind === "old data still there")
      cpSync(original.paths.userData, moved.userData, { recursive: true });
    else renameSync(original.paths.userData, moved.userData);
    const cwd = join(moved.worktreesDir, task);
    const workspace = new WorkspaceService(moved, { pool: false });
    const start = workspace.createTaskWorktree(task, inside ? moved.defaultWorkspaceDir : project);
    const outcome = await start.then(
      () => "repaired",
      (error: unknown) => {
        if (!(error instanceof SaidError)) throw error;
        return "leftAlone";
      },
    );
    const oldStays = kind === "old data still there";
    expect(outcome).toBe(decisions[oldStays ? "oldDataStillThere" : "movedData"]);
    expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(edit);
    const readable = oldStays ? copy.cwd : cwd;
    expect(await git(readable, ["rev-parse", "--absolute-git-dir"])).toBe(
      inside ? entry.replace(original.paths.userData, moved.userData) : entry,
    );
    expect(await git(readable, ["rev-parse", copyMarkFor(task)])).toBe(mark);
    expect(await git(readable, ["show", ":meter-notes.txt"])).toBe(edit.trimEnd());
    expect(await git(readable, ["symbolic-ref", "--short", "HEAD"])).toBe(copy.branch);
  },
);
