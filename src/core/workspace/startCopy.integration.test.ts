import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SaidError } from "@shared/i18n/saidError";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import decisions from "../../../tests/proofs/task-copy-ownership/cases.generated.json";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { keepAwayCopies } from "./awayCopies";
import { APP_GIT_IDENTITY, git } from "./git";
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

it.each([
  "external project",
  "project inside the moved data",
  "restored from backup",
  "old data still there",
] as const)("reconnects only a verified unfinished start after a data move: %s", async (kind) => {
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
  if (kind === "old data still there" || kind === "restored from backup") {
    cpSync(original.paths.userData, moved.userData, { recursive: true });
    if (kind === "restored from backup") rmSync(original.paths.userData, { recursive: true });
  } else renameSync(original.paths.userData, moved.userData);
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
});

it("keeps both unfinished starts’ indexes when the first one prunes after a data move", async () => {
  const original = await service({ pool: false });
  const project = (await service({ pool: false })).paths.defaultWorkspaceDir;
  const tasks = [task, "meter-inventory"];
  for (const id of tasks) {
    const copy = await original.workspace.createTaskWorktree(id, project);
    writeFileSync(join(copy.cwd, "meter-notes.txt"), `${edit}${id}\n`);
    await git(copy.cwd, ["add", "meter-notes.txt"]);
  }
  const moved = appPathsFor(join(scratchDir("meter-data-"), "moved"));
  renameSync(original.paths.userData, moved.userData);
  keepAwayCopies(moved.worktreesDir, () => false);
  const workspace = new WorkspaceService(moved, { pool: false });
  await workspace.createTaskWorktree(task, project);
  const second = await workspace.createTaskWorktree("meter-inventory", project);
  expect(await git(second.cwd, ["show", ":meter-notes.txt"])).toBe(`${edit}meter-inventory`);
});

it("a work computer refuses a same-branch copy in another project’s clone", async () => {
  const project = (await service()).paths.defaultWorkspaceDir;
  const other = (await service()).paths.defaultWorkspaceDir;
  const data = scratchDir("meter-work-data-");
  const copies = new WorkingCopies(data, { pool: false });
  const first = await copies.prepare(task, { origin: project });
  const second = await copies.prepare("meter-inventory", { origin: other });
  const repo = await git(second.dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const own = await git(first.dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  await git(own, ["worktree", "move", first.dir, join(data, "saved-reading")]);
  await git(repo, ["worktree", "add", "-b", first.branch, first.dir]);
  const file = join(first.dir, "meter-notes.txt");
  writeFileSync(file, edit);
  await expect(
    copies.prepare(task, { origin: project }, undefined, undefined, first.branch),
  ).rejects.toBeInstanceOf(SaidError);
  expect(readFileSync(file, "utf8")).toBe(edit);
  expect(await git(first.dir, ["for-each-ref", copyMarkFor(task)])).toBe("");
});

it("a work computer marks a legacy checkout it follows to a new address while detached", async () => {
  const project = (await service()).paths.defaultWorkspaceDir;
  const moved = join(scratchDir("moved-meter-project-"), "project");
  const data = scratchDir("meter-work-data-");
  const copies = new WorkingCopies(data, { pool: false });
  const first = await copies.prepare(task, { origin: project });
  const entry = await git(first.dir, ["rev-parse", "--absolute-git-dir"]);
  await git(first.dir, ["update-ref", "-d", copyMarkFor(task)]);
  rmSync(join(data, "copy-notes", `${task}.json`));
  await git(first.dir, ["checkout", "--detach"]);
  renameSync(project, moved);
  const next = await copies.prepare(
    task,
    { origin: moved },
    undefined,
    undefined,
    first.branch,
    undefined,
    undefined,
    undefined,
    true,
  );
  expect(next.dir).toBe(first.dir);
  expect(await git(next.dir, ["rev-parse", "--absolute-git-dir"])).toBe(entry);
  expect(await git(next.dir, ["for-each-ref", "--format=%(refname)", copyMarkFor(task)])).toBe(
    copyMarkFor(task),
  );
});

it("the startup refusal distinguishes a known copy on another branch from an unknown one", async () => {
  const { workspace, paths } = await service({ pool: false });
  const copy = await workspace.createTaskWorktree(task);
  await git(copy.cwd, ["checkout", "-b", "meter-calibration"]);
  writeFileSync(join(copy.cwd, "meter-notes.txt"), edit);
  await expect(workspace.createTaskWorktree(task, paths.defaultWorkspaceDir)).rejects.toThrow(
    "refuse to reuse it",
  );
  expect(await git(copy.cwd, ["branch", "--show-current"])).toBe("meter-calibration");
});

it("a failed start at an empty path keeps the note of the copy that moved away", async () => {
  const { workspace, paths } = await service({ pool: false });
  const first = await workspace.createTaskWorktree(task);
  const note = join(paths.userData, "copy-notes", `${task}.json`);
  const before = readFileSync(note, "utf8");
  const away = join(scratchDir("meter-copy-away-"), "copy");
  await git(first.repoDir, ["worktree", "move", first.cwd, away]);
  await git(first.repoDir, [
    ...APP_GIT_IDENTITY,
    "commit",
    "--allow-empty",
    "-m",
    "Record a new reading",
  ]);
  const headSha = await git(first.repoDir, ["rev-parse", "HEAD"]);
  await expect(workspace.createTaskWorktree(task, first.repoDir, { headSha })).rejects.toThrow(
    "The task's branch holds another commit",
  );
  expect(existsSync(first.cwd)).toBe(false);
  expect(readFileSync(note, "utf8")).toBe(before);
});
