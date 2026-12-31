import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SaidError } from "@shared/i18n/saidError";
import { expect, it, vi } from "vitest";
import { holdCopy } from "../../../tests/helpers/copyInUse";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { service } from "../../../tests/helpers/workspaceServices";
import decisions from "../../../tests/proofs/task-copy-ownership/cases.generated.json";
import { homeCopies } from "../computers/homeCopies";
import { WorkingCopies } from "../helper/workingCopies";
import { handOverCopy } from "../homeMove/handOverCopies";
import { HandOverJournal } from "../homeMove/handOverJournal";
import { appPathsFor } from "../paths";
import { copyOwnership, type TaskCopyClaim } from "./chosenCopies";
import { RELOCATION_PRUNE_LOCK } from "./copyPlaces";
import * as gitCommands from "./git";
import { git } from "./git";
import { defaultTaskBranch, markTaskBranch } from "./taskBranches";
import { WorkspaceService } from "./workspaceService";
import { WorktreePool } from "./worktreePool";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const task = "meter-adjustment";
const markName = "infinitary-copy.json";
const writingName = `${markName}.writing`;

const entryOf = (cwd: string) => git(cwd, ["rev-parse", "--absolute-git-dir"]);

async function replay(name: keyof typeof decisions, claim: TaskCopyClaim) {
  const read = await copyOwnership(claim);
  const actual =
    read.kind === "linked"
      ? read.mark === "current"
        ? "linkedAdmitted"
        : "linkedUnmarked"
      : read.kind === "vacant" || read.kind === "plain"
        ? read.kind
        : "refuse";
  expect(actual, name).toBe(decisions[name]);
}

const fixtureEdit = "Use the current reading before applying the offset.\n";

async function addLegacyCopy(repo: string, cwd: string) {
  mkdirSync(dirname(cwd), { recursive: true });
  await git(repo, ["worktree", "add", "-b", defaultTaskBranch(task), cwd]);
  writeFileSync(join(cwd, "meter-notes.txt"), fixtureEdit);
  return git(cwd, ["rev-parse", "--absolute-git-dir"]);
}

it("marks an acquired task copy in its own Git entry without changing the default folder", async () => {
  const { workspace, paths } = await service({ pool: false });
  const repo = paths.defaultWorkspaceDir;
  const original = await git(repo, ["rev-parse", "HEAD"]);
  const cwd = join(paths.worktreesDir, task);
  const claim = { repo, cwd, taskId: task, dataDir: paths.userData };
  await replay("vacant", claim);
  await expect(workspace.createTaskWorktree(task)).resolves.toMatchObject({ cwd });
  await replay("marked", claim);
  const entry = await git(cwd, ["rev-parse", "--absolute-git-dir"]);
  expect(JSON.parse(readFileSync(join(entry, markName), "utf8"))).toEqual({
    task,
    path: realpathSync(cwd),
    data: realpathSync(paths.userData),
  });
  expect(await git(cwd, ["status", "--porcelain"])).toBe("");
  expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(original);
});

it("keeps pre-mark working files and recognizes the same linked copy on a retry", async () => {
  const { workspace, paths } = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  const entry = await addLegacyCopy(paths.defaultWorkspaceDir, cwd);
  await replay("legacy", {
    repo: paths.defaultWorkspaceDir,
    cwd,
    taskId: task,
    dataDir: paths.userData,
  });
  await expect(workspace.createTaskWorktree(task)).resolves.toMatchObject({ cwd });
  expect(await git(cwd, ["rev-parse", "--absolute-git-dir"])).toBe(entry);
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  expect(JSON.parse(readFileSync(join(entry, markName), "utf8"))).toMatchObject({ task });
});

it("reuses an unmarked review copy at the path its record kept outside the managed folders", async () => {
  const { workspace, paths } = await service({ pool: false });
  const repo = paths.defaultWorkspaceDir;
  const cwd = join(scratchDir("handed-over-review-"), "meter-review");
  const branch = "inf/review-meter-offset";
  const headSha = await git(repo, ["rev-parse", "HEAD"]);
  await git(repo, ["worktree", "add", "-b", branch, cwd]);
  const entry = await entryOf(cwd);
  expect(existsSync(join(entry, markName))).toBe(false);

  const start = () =>
    workspace.createTaskWorktree(task, repo, { headSha, copy: cwd }, undefined, branch);
  const claim = { repo, cwd, taskId: task, dataDir: paths.userData, recordedBranch: branch };
  await replay("unconfirmedOutside", claim);
  await expect(start()).rejects.toThrow(/The branch inf\/review-meter-offset/);
  expect(existsSync(join(entry, markName))).toBe(false);

  await markTaskBranch(repo, branch, task);
  await replay("savedOutside", claim);
  await expect(start()).resolves.toEqual({ taskId: task, cwd, branch, repoDir: repo });
  expect(await entryOf(cwd)).toBe(entry);
  expect(await git(cwd, ["rev-parse", "HEAD"])).toBe(headSha);
  expect(JSON.parse(readFileSync(join(entry, markName), "utf8"))).toEqual({
    task,
    path: realpathSync(cwd),
    data: realpathSync(paths.userData),
  });
});

it.each(["matching branch name", "branch claim but another task’s ownership mark"] as const)(
  "refuses a linked copy from another project with a %s",
  async (caseName) => {
    const { workspace, paths } = await service({ pool: false });
    const foreign = await service({ pool: false });
    const cwd = join(paths.worktreesDir, task);
    const repo = foreign.paths.defaultWorkspaceDir;
    const entry = await addLegacyCopy(repo, cwd);
    const mark = join(entry, markName);
    const hasBranchClaim = caseName === "branch claim but another task’s ownership mark";
    const otherMark = JSON.stringify({
      task: "meter-calibration",
      path: cwd,
      data: paths.userData,
    });
    if (hasBranchClaim) {
      await markTaskBranch(repo, defaultTaskBranch(task), task);
      writeFileSync(mark, otherMark);
      await replay("wrongMark", { repo, cwd, taskId: task, dataDir: paths.userData });
    }
    await replay("foreign", {
      repo: paths.defaultWorkspaceDir,
      cwd,
      taskId: task,
      dataDir: paths.userData,
    });
    const input = await git(cwd, ["status", "--porcelain"]);
    const attempt = await workspace.createTaskWorktree(task).then(
      () => "started",
      () => "refused",
    );
    expect(attempt).toBe("refused");
    expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    expect(await git(cwd, ["rev-parse", "--absolute-git-dir"])).toBe(entry);
    expect(await git(cwd, ["status", "--porcelain"])).toBe(input);
    if (hasBranchClaim) expect(readFileSync(mark, "utf8")).toBe(otherMark);
    else expect(existsSync(mark)).toBe(false);
  },
);

it.each(["task", "path", "data", "malformed"] as const)(
  "refuses the existing copy with a %s mark mismatch instead of replacing the mark",
  async (wrong) => {
    const { workspace, paths } = await service({ pool: false });
    const cwd = join(paths.worktreesDir, task);
    const entry = await addLegacyCopy(paths.defaultWorkspaceDir, cwd);
    const claim = { task, path: realpathSync(cwd), data: realpathSync(paths.userData) };
    const others = {
      task: "meter-calibration",
      path: join(paths.worktreesDir, "meter-calibration"),
      data: dirname(realpathSync(paths.userData)),
    };
    const bytes =
      wrong === "malformed" ? '{"task":' : JSON.stringify({ ...claim, [wrong]: others[wrong] });
    const mark = join(entry, markName);
    writeFileSync(mark, bytes);
    await replay("wrongMark", {
      repo: paths.defaultWorkspaceDir,
      cwd,
      taskId: task,
      dataDir: paths.userData,
    });
    const attempt = await workspace.createTaskWorktree(task).then(
      () => "started",
      () => "refused",
    );
    expect(readFileSync(mark, "utf8")).toBe(bytes);
    expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    expect(attempt).toBe("refused");
  },
);

it("does not take a linked checkout whose Git entry points back to a different path", async () => {
  const { workspace, paths } = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  const entry = await addLegacyCopy(paths.defaultWorkspaceDir, cwd);
  const backLink = join(entry, "gitdir");
  const changedBackLink = `${join(paths.worktreesDir, "meter-inspection", ".git")}\n`;
  writeFileSync(backLink, changedBackLink);
  await replay("brokenLink", {
    repo: paths.defaultWorkspaceDir,
    cwd,
    taskId: task,
    dataDir: paths.userData,
  });
  const attempt = await workspace.createTaskWorktree(task).then(
    () => "started",
    () => "refused",
  );
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  expect(readFileSync(backLink, "utf8")).toBe(changedBackLink);
  expect(attempt).toBe("refused");
});

it("can recover an unmarked same-project checkout on the task branch at the managed path", async () => {
  const { workspace, paths } = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  const repo = paths.defaultWorkspaceDir;
  const entry = await addLegacyCopy(repo, cwd);
  const receipt = JSON.stringify({
    task,
    path: realpathSync(cwd),
    data: realpathSync(paths.userData),
  });
  const mark = join(entry, markName);
  writeFileSync(mark, receipt);
  const parked = join(paths.userData, "parked-meter-work");
  await git(repo, ["worktree", "move", cwd, parked]);
  await git(repo, ["worktree", "add", "--force", cwd, defaultTaskBranch(task)]);
  const replacement = await git(cwd, ["rev-parse", "--absolute-git-dir"]);
  const foreignNote = "Independent meter reading; leave this note with its own worktree.\n";
  writeFileSync(join(cwd, "meter-notes.txt"), foreignNote);
  await expect(workspace.createTaskWorktree(task)).resolves.toMatchObject({ cwd });
  expect(readFileSync(join(parked, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(foreignNote);
  expect(readFileSync(mark, "utf8")).toBe(receipt);
  expect(JSON.parse(readFileSync(join(replacement, markName), "utf8"))).toMatchObject({ task });
});

it("preserves the edit in a stranded linked worktree but clears an ordinary leftover folder", async () => {
  const { paths, workspace } = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  const entry = await addLegacyCopy(paths.defaultWorkspaceDir, cwd);
  rmSync(entry, { recursive: true });
  const pointer = readFileSync(join(cwd, ".git"), "utf8");
  await expect(workspace.createTaskWorktree(task)).rejects.toBeInstanceOf(SaidError);
  expect(readFileSync(join(cwd, ".git"), "utf8")).toBe(pointer);
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);

  const plain = join(paths.worktreesDir, "empty-start");
  mkdirSync(plain);
  writeFileSync(join(plain, "interrupted-start.txt"), "A leftover start marker.\n");
  await replay("plain", {
    repo: paths.defaultWorkspaceDir,
    cwd: plain,
    taskId: "empty-start",
    dataDir: paths.userData,
  });
  await expect(workspace.createTaskWorktree("empty-start")).resolves.toMatchObject({ cwd: plain });
  expect(existsSync(join(plain, "interrupted-start.txt"))).toBe(false);
});

it("reuses an untorn mark through a data-directory alias and recovers a pending mark write", async () => {
  const { paths, workspace } = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  const entry = await addLegacyCopy(paths.defaultWorkspaceDir, cwd);
  const working = join(entry, writingName);
  writeFileSync(working, '{"task":');
  await workspace.createTaskWorktree(task);
  expect(existsSync(working)).toBe(false);
  const bytes = readFileSync(join(entry, markName), "utf8");
  const alias = join(scratchDir("copy-data-alias-"), "data");
  symlinkSync(paths.userData, alias, process.platform === "win32" ? "junction" : "dir");
  const alternate = new WorkspaceService(appPathsFor(alias), { pool: false });
  await expect(alternate.createTaskWorktree(task)).resolves.toMatchObject({
    cwd: join(alias, "worktrees", task),
  });
  expect(readFileSync(join(entry, markName), "utf8")).toBe(bytes);
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
});

async function movedCopyFixture(projectStays: boolean, relativeLinks = false) {
  const { paths, workspace } = await service({ pool: false });
  const project = projectStays
    ? (await service({ pool: false })).paths.defaultWorkspaceDir
    : paths.defaultWorkspaceDir;
  if (relativeLinks) await git(project, ["config", "worktree.useRelativePaths", "true"]);
  const { cwd, branch } = await workspace.createTaskWorktree(task, project);
  const entry = await entryOf(cwd);
  writeFileSync(join(cwd, "meter-notes.txt"), fixtureEdit);
  const moved = appPathsFor(join(scratchDir("restored-data-"), "data"));
  const newCwd = join(moved.worktreesDir, task);
  return { paths, project, cwd, branch, entry, moved, newCwd };
}

it.each(["project in the data folder", "external project with repaired Git links"] as const)(
  "starts after the app data moves, keeping the same copy: %s",
  async (setup) => {
    const projectStays = setup === "external project with repaired Git links";
    const { paths, project, cwd, branch, entry, moved, newCwd } =
      await movedCopyFixture(projectStays);
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    await git(cwd, ["add", "meter-notes.txt"]);
    const index = await git(cwd, ["ls-files", "--stage"]);
    renameSync(paths.userData, moved.userData);
    const newRepo = projectStays ? project : moved.defaultWorkspaceDir;
    const newEntry = projectStays ? entry : join(newRepo, ".git", "worktrees", basename(entry));
    if (projectStays) {
      await git(newRepo, ["worktree", "repair", newCwd]);
      await replay("relocatedMark", {
        repo: newRepo,
        cwd: newCwd,
        taskId: task,
        dataDir: moved.userData,
      });
    }
    const startup = new WorkspaceService(moved, { pool: false });
    const result = await startup.createTaskWorktree(task, newRepo);
    expect(result.cwd === newCwd ? "repaired" : "leftAlone").toBe(decisions.movedData);
    expect(result.branch).toBe(branch);
    expect(await entryOf(newCwd)).toBe(realpathSync(newEntry));
    expect(await git(newCwd, ["rev-parse", "HEAD"])).toBe(head);
    expect(await git(newCwd, ["ls-files", "--stage"])).toBe(index);
    expect(readFileSync(join(newCwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    expect(readFileSync(join(newEntry, "gitdir"), "utf8").trim()).toBe(
      `${realpathSync(newCwd).split(sep).join("/")}/.git`,
    );
    expect(JSON.parse(readFileSync(join(newEntry, markName), "utf8"))).toEqual({
      task,
      data: realpathSync(moved.userData),
      path: realpathSync(newCwd),
    });
  },
);

it.each(["oldDataStillThere", "wrongEntry", "wrongBacklink", "wrongRelocatedBranch"] as const)(
  "does not reattach or alter an unconfirmed relocated copy: %s",
  async (caseName) => {
    const { paths, project, cwd, entry, moved, newCwd } = await movedCopyFixture(true);
    if (caseName === "wrongRelocatedBranch") await git(cwd, ["checkout", "--detach"]);
    if (caseName === "oldDataStillThere")
      cpSync(paths.userData, moved.userData, { recursive: true });
    else renameSync(paths.userData, moved.userData);
    if (caseName === "wrongEntry") {
      const foreign = await service({ pool: false });
      const copy = await foreign.workspace.createTaskWorktree(task);
      writeFileSync(join(newCwd, ".git"), readFileSync(join(copy.cwd, ".git")));
    }
    if (caseName === "wrongBacklink") {
      const anotherCopy = join(scratchDir("linked-elsewhere-"), "review");
      await git(project, ["worktree", "add", "--detach", anotherCopy]);
      writeFileSync(join(entry, "gitdir"), `${join(anotherCopy, ".git")}\n`);
    }
    const files = [join(newCwd, ".git"), join(entry, "gitdir"), join(entry, markName)];
    const before = files.map((file) => readFileSync(file, "utf8"));
    const startup = new WorkspaceService(moved, { pool: false });
    const result = await startup.createTaskWorktree(task, project).then(
      () => "repaired",
      (error: unknown) => {
        expect(error).toBeInstanceOf(SaidError);
        return "leftAlone";
      },
    );
    expect(result).toBe(decisions[caseName]);
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
    expect(readFileSync(join(newCwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    if (caseName === "oldDataStillThere")
      expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  },
);

it.each(["older task starts", "new task starts", "another task closes", "direct pruning"] as const)(
  "keeps staged work for both relocated copies when %s first",
  async (first) => {
    const { paths, workspace } = await service({ pool: false });
    const project = (await service({ pool: false })).paths.defaultWorkspaceDir;
    const moved = appPathsFor(join(scratchDir("two-moved-copies-"), "data"));
    const ids = ["reading-offset", "meter-inventory"] as const;
    const copies = await Promise.all(
      ids.map(async (id) => {
        const { cwd, branch } = await workspace.createTaskWorktree(id, project);
        const filename = `${id}.txt`;
        const staged = `Record ${id} before adjusting the meter.\n`;
        writeFileSync(join(cwd, filename), staged);
        await git(cwd, ["add", filename]);
        const edited = `${staged}Check this against the field notebook.\n`;
        writeFileSync(join(cwd, filename), edited);
        return { id, branch, filename, staged, edited, entry: await entryOf(cwd) };
      }),
    );
    renameSync(paths.userData, moved.userData);
    const startup = new WorkspaceService(moved, { pool: false });
    if (first === "another task closes") {
      const id = "current-reading";
      const cwd = join(moved.worktreesDir, id);
      const branch = defaultTaskBranch(id);
      await git(project, ["worktree", "add", "-b", branch, cwd]);
      await startup.removeTaskWorktree({ taskId: id, cwd, branch, repoDir: project });
      expect(await git(project, ["branch", "--list", branch])).toBe("");
    }
    if (first === "older task starts") await startup.createTaskWorktree(ids[0], project);
    if (first === "new task starts") await startup.createTaskWorktree("next-reading", project);
    if (first === "direct pruning") {
      const away = join(scratchDir("discarded-review-"), "copy");
      await git(project, ["worktree", "add", "--detach", away]);
      const strayEntry = await entryOf(away);
      rmSync(away, { recursive: true });
      await git(project, ["worktree", "prune", "--expire=now"]);
      expect(existsSync(strayEntry) ? "retained" : "pruned").toBe(decisions.pruneUnrelatedEntry);
    }

    if (first !== "direct pruning") {
      for (const copy of copies)
        expect(JSON.parse(readFileSync(join(copy.entry, markName), "utf8"))).toMatchObject({
          data: realpathSync(moved.userData),
        });
    }
    for (const copy of copies) {
      expect(existsSync(join(copy.entry, "index")) ? "retained" : "pruned", copy.id).toBe(
        decisions.pruneWaitingCopy,
      );
      const { cwd, branch } = await startup.createTaskWorktree(copy.id, project);
      expect(cwd).toBe(join(moved.worktreesDir, copy.id));
      expect(branch).toBe(copy.branch);
      expect(await entryOf(cwd)).toBe(copy.entry);
      expect(await git(cwd, ["show", `:${copy.filename}`])).toBe(copy.staged.trimEnd());
      expect(readFileSync(join(cwd, copy.filename), "utf8")).toBe(copy.edited);
    }
  },
);

it.each(["absolute", "relative"] as const)(
  "starts at the original commit when the task’s folder did not come with the app data: %s links",
  async (links) => {
    const relativeLinks = links === "relative";
    const { paths, project, cwd, branch, entry, moved, newCwd } = await movedCopyFixture(
      !relativeLinks,
      relativeLinks,
    );
    const head = await git(cwd, ["rev-parse", "HEAD"]);
    expect(isAbsolute(readFileSync(join(entry, "gitdir"), "utf8").trim())).toBe(!relativeLinks);
    const name = relative(realpathSync(paths.userData), realpathSync(entry));
    renameSync(paths.userData, moved.userData);
    rmSync(newCwd, { recursive: true });
    const stale = relativeLinks ? join(moved.userData, name) : entry;
    expect(existsSync(join(stale, markName))).toBe(true);
    writeFileSync(join(stale, "locked"), RELOCATION_PRUNE_LOCK, { flag: "wx" });

    const startup = new WorkspaceService(moved, { pool: false });
    await expect(
      startup.createTaskWorktree(task, relativeLinks ? moved.defaultWorkspaceDir : project),
    ).resolves.toMatchObject({ cwd: newCwd, branch, acquired: { source: "new" } });
    expect(await git(newCwd, ["rev-parse", "HEAD"])).toBe(head);
    const fresh = await entryOf(newCwd);
    expect(existsSync(join(stale, "locked")) ? "retained" : "pruned").toBe(
      decisions.pruneMissingOwnCopy,
    );
    expect(JSON.parse(readFileSync(join(fresh, markName), "utf8"))).toEqual({
      task,
      data: realpathSync(moved.userData),
      path: realpathSync(newCwd),
    });
  },
);

it("removes the task branch when discarding its copy after app data moves", async () => {
  const { paths, project, branch, entry, moved, newCwd } = await movedCopyFixture(true);
  renameSync(paths.userData, moved.userData);
  const workspace = new WorkspaceService(moved, { pool: false });
  const home = homeCopies(workspace, async () => ({
    taskId: task,
    cwd: newCwd,
    branch,
    repoDir: project,
  }));

  await home.discard(task);
  await workspace.deletionsSettled();
  expect(existsSync(newCwd)).toBe(false);
  expect(await git(project, ["branch", "--list", branch])).toBe("");
  expect(existsSync(entry) ? "retained" : "pruned").toBe(decisions.pruneMissingOwnCopy);
});

it("removes the home’s leftover task branch when its folder did not come with the data", async () => {
  const { paths, project, branch, entry, moved, newCwd } = await movedCopyFixture(true);
  renameSync(paths.userData, moved.userData);
  rmSync(newCwd, { recursive: true });
  const workspace = new WorkspaceService(moved, { pool: false });
  const home = homeCopies(workspace, async () => ({
    taskId: task,
    cwd: "",
    branch,
    repoDir: project,
  }));
  await expect(home.discard(task)).resolves.toBeUndefined();
  expect(await git(project, ["branch", "--list", branch])).toBe("");
  expect(existsSync(entry) ? "retained" : "pruned").toBe(decisions.pruneMissingOwnCopy);
});

it("removes the work computer’s leftover task branch when its folder did not come with the data", async () => {
  const origin = (await service({ pool: false })).paths.defaultWorkspaceDir;
  const data = scratchDir("work-before-restore-");
  const prior = new WorkingCopies(data, { pool: false });
  const copy = await prior.prepare(task, { origin });
  const entry = await entryOf(copy.dir);
  const common = await git(copy.dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const entryName = relative(realpathSync(data), realpathSync(entry));
  const commonName = relative(realpathSync(data), realpathSync(common));
  const moved = join(scratchDir("work-after-restore-"), "data");
  renameSync(data, moved);
  rmSync(join(moved, "worktrees", task), { recursive: true });
  const work = new WorkingCopies(moved, { pool: false });
  await expect(work.discard(task)).resolves.toBeUndefined();
  expect(await git(join(moved, commonName), ["branch", "--list", copy.branch])).toBe("");
  expect(existsSync(join(moved, entryName)) ? "retained" : "pruned").toBe(
    decisions.pruneMissingOwnCopy,
  );
});

it.each(["unlocked", "already locked by the user"] as const)(
  "closes and removes an unrelated branch while a moved copy stays detached and %s",
  async (protection) => {
    const { paths, project, cwd, entry, moved, newCwd } = await movedCopyFixture(true);
    await git(cwd, ["checkout", "--detach"]);
    const name = "meter-notes.txt";
    await git(cwd, ["add", name]);
    const staged = await git(cwd, ["show", `:${name}`]);
    const edited = `${fixtureEdit}Compare with the notebook before leaving.\n`;
    writeFileSync(join(cwd, name), edited);
    const index = readFileSync(join(entry, "index"));
    const locked = join(entry, "locked");
    if (protection !== "unlocked")
      await git(project, ["worktree", "lock", "--reason", "Drive disconnected", cwd]);
    const oldLock = existsSync(locked) ? readFileSync(locked, "utf8") : undefined;
    renameSync(paths.userData, moved.userData);
    const closing = "current-reading";
    const closingPath = join(moved.worktreesDir, closing);
    const closingBranch = defaultTaskBranch(closing);
    await git(project, ["worktree", "add", "-b", closingBranch, closingPath]);
    const closingEntry = await entryOf(closingPath);

    const startup = new WorkspaceService(moved, { pool: false });
    await startup.removeTaskWorktree({
      taskId: closing,
      cwd: closingPath,
      branch: closingBranch,
      repoDir: project,
    });
    expect(await git(project, ["branch", "--list", closingBranch])).toBe("");
    expect(existsSync(closingEntry) ? "retained" : "pruned").toBe(decisions.pruneUnrelatedEntry);
    expect(readFileSync(join(entry, "index"))).toEqual(index);
    expect(await git(newCwd, ["show", `:${name}`])).toBe(staged);
    expect(readFileSync(join(newCwd, name), "utf8")).toBe(edited);
    if (oldLock !== undefined)
      expect(existsSync(locked) ? "retained" : "pruned").toBe(decisions.pruneUserLockedCopy);
    expect(existsSync(locked) ? readFileSync(locked, "utf8") : undefined).toBe(oldLock);
  },
);

it("refuses another project's linked copy both on move rehearsal and on landing", async () => {
  const { paths, workspace } = await service({ pool: false });
  const foreign = await service({ pool: false });
  const cwd = join(paths.worktreesDir, task);
  await addLegacyCopy(foreign.paths.defaultWorkspaceDir, cwd);
  const repo = paths.defaultWorkspaceDir;
  const branch = defaultTaskBranch(task);
  const head = await git(repo, ["rev-parse", "HEAD"]);
  const noHead = await workspace.rehearseMovingWorktree(task, repo, undefined, branch);
  const knownHead = await workspace.rehearseMovingWorktree(task, repo, head, branch);
  expect(noHead).toMatchObject({ refused: { kind: "path" } });
  expect(knownHead).toMatchObject({ refused: { kind: "path" } });
  await expect(workspace.createTaskWorktree(task, repo, { headSha: head })).rejects.toBeInstanceOf(
    SaidError,
  );
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
});

async function parkCopy() {
  const { paths, workspace } = await service({ pool: false });
  const pool = new WorktreePool(paths.worktreePoolDir, (dir) =>
    rm(dir, { force: true, recursive: true }),
  );
  const repo = paths.defaultWorkspaceDir;
  const first = await workspace.createTaskWorktree(task);
  const entry = await entryOf(first.cwd);
  const file = join(entry, markName);
  const pending = join(entry, writingName);
  const receipt = JSON.stringify({
    task,
    path: realpathSync(first.cwd),
    data: realpathSync(paths.userData),
  });
  writeFileSync(file, receipt);
  writeFileSync(pending, "interrupted marker write");
  expect(await pool.park(first.cwd, repo)).toBe(true);
  await pool.settled();
  expect(pool.idle()).toHaveLength(1);
  return { paths, workspace, pool, repo, entry, file, pending, receipt };
}

it("keeps the task mark when a copy in use cannot park, then clears it after retirement", async () => {
  const { paths, workspace } = await service();
  const copy = await workspace.createTaskWorktree(task);
  const entry = await entryOf(copy.cwd);
  const mark = join(entry, markName);
  const before = readFileSync(mark, "utf8");
  const free = await holdCopy(copy.cwd);

  await expect(workspace.retireTaskWorktree(copy)).resolves.toMatchObject({
    outcome: "kept",
    inUse: true,
  });
  expect(readFileSync(mark, "utf8")).toBe(before);
  expect(await git(copy.cwd, ["symbolic-ref", "--short", "HEAD"])).toBe(copy.branch);

  await free();
  await expect(workspace.retireTaskWorktree(copy)).resolves.toMatchObject({ outcome: "removed" });
  await workspace.poolSettled();
  const parked = dirname(resolve(entry, readFileSync(join(entry, "gitdir"), "utf8").trim()));
  expect(dirname(dirname(parked))).toBe(realpathSync(paths.worktreePoolDir));
  expect(existsSync(mark)).toBe(false);
});

it("parks an unmarked slot so a later task does not inherit the finished task's ownership", async () => {
  const { file, pending } = await parkCopy();
  expect(existsSync(file)).toBe(false);
  expect(existsSync(pending)).toBe(false);
});

it("hands out an unmarked slot even when a leftover mark was on it, and a cut start can take it back", async () => {
  const { paths, workspace, pool, repo, entry, file, pending, receipt } = await parkCopy();
  writeFileSync(file, receipt);
  writeFileSync(pending, "interrupted marker write");
  const next = "meter-inspection";
  const target = join(paths.worktreesDir, next);
  expect(await pool.acquire(repo, target)).toBe(true);
  expect(await entryOf(target)).toBe(entry);
  await replay("poolArrival", { repo, cwd: target, taskId: next, dataDir: paths.userData });
  expect(existsSync(file)).toBe(false);
  expect(existsSync(pending)).toBe(false);
  await expect(workspace.createTaskWorktree(next)).resolves.toMatchObject({
    cwd: target,
    acquired: { source: "pool" },
  });
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ task: next });
});

it("does not move a warm slot into a folder that already stands at the target", async () => {
  const { paths, pool, repo } = await parkCopy();
  const idle = pool.idle();
  const target = join(paths.worktreesDir, "meter-inspection");
  mkdirSync(target);
  writeFileSync(join(target, "meter-notes.txt"), fixtureEdit);
  expect(await pool.acquire(repo, target)).toBe(false);
  expect(pool.idle()).toEqual(idle);
  expect(readFileSync(join(target, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
});

it("leaves the work service's mark behind when the first mate takes over its working copy", async () => {
  const { paths, workspace } = await service({ pool: false });
  const workPaths = appPathsFor(join(paths.userData, "work"));
  const clone = join(workPaths.userData, "project");
  mkdirSync(workPaths.userData);
  await git(workPaths.userData, ["clone", "--quiet", paths.defaultWorkspaceDir, clone]);
  const helper = new WorkspaceService(workPaths, { pool: false });
  const { cwd } = await helper.createTaskWorktree(task, clone);
  const from = await entryOf(cwd);
  writeFileSync(
    join(from, markName),
    JSON.stringify({ task, path: realpathSync(cwd), data: realpathSync(workPaths.userData) }),
  );
  writeFileSync(join(from, writingName), '{"task":');
  writeFileSync(join(cwd, "meter-notes.txt"), fixtureEdit);
  const aside = join(paths.userData, "handover-aside");
  const project = paths.defaultWorkspaceDir;
  await expect(
    handOverCopy(
      { copy: cwd, project, task, aside, pack: join(aside, "work.pack") },
      new HandOverJournal([], () => undefined, aside),
      () => undefined,
    ),
  ).resolves.toBe("linked");
  const to = await entryOf(cwd);
  expect(to).not.toBe(from);
  expect(existsSync(join(to, markName))).toBe(false);
  expect(existsSync(join(to, writingName))).toBe(false);
  await replay("handover", { repo: project, cwd, taskId: task, dataDir: paths.userData });
  const headSha = await git(cwd, ["rev-parse", "HEAD"]);
  // Passing only the existing path is how a review refresh on the receiving home finds it.
  await expect(workspace.createTaskWorktree(task, project, { headSha, copy: cwd })).rejects.toThrow(
    /has edits/,
  );
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  rmSync(join(cwd, "meter-notes.txt"));
  await expect(
    workspace.createTaskWorktree(task, project, { headSha, copy: cwd }),
  ).resolves.toMatchObject({ cwd });
  expect(JSON.parse(readFileSync(join(to, markName), "utf8"))).toMatchObject({
    task,
    data: realpathSync(paths.userData),
  });
});

it("refuses the helper's fast retry before it changes the replacement project's remotes", async () => {
  const { paths } = await service({ pool: false });
  const foreign = await service({ pool: false });
  const data = scratchDir("copy-work-service-");
  const copies = new WorkingCopies(data, { pool: false });
  const project = { origin: paths.defaultWorkspaceDir };
  const { dir } = await copies.prepare(task, project);
  const common = await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  await git(common, ["worktree", "move", dir, join(data, "original-copy")]);
  const foreignEntry = await addLegacyCopy(foreign.paths.defaultWorkspaceDir, dir);
  const config = join(foreign.paths.defaultWorkspaceDir, ".git", "config");
  const original = readFileSync(config, "utf8");
  await expect(copies.prepare(task, project)).rejects.toBeInstanceOf(SaidError);
  expect(readFileSync(config, "utf8")).toBe(original);
  expect(existsSync(join(foreignEntry, markName))).toBe(false);
  expect(readFileSync(join(dir, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
});

it("does not hand out the path when the slot that arrived there has been swapped", async () => {
  const { paths, pool, repo } = await parkCopy();
  const other = await service({ pool: false });
  const target = join(paths.worktreesDir, "meter-inspection");
  const aside = join(paths.userData, "previous-pool-copy");
  const runGit = gitCommands.git;
  // Put the competing move immediately after Git's real move, before acquisition returns.
  const swap = vi.spyOn(gitCommands, "git").mockImplementation(async (dir, args, options) => {
    const answer = await runGit(dir, args, options);
    if (args[0] === "worktree" && args[1] === "move" && args[3] === target) {
      await runGit(repo, ["worktree", "move", target, aside]);
      await runGit(other.paths.defaultWorkspaceDir, ["worktree", "add", "--detach", target]);
      writeFileSync(join(target, "meter-notes.txt"), fixtureEdit);
    }
    return answer;
  });
  try {
    await expect(pool.acquire(repo, target)).rejects.toBeInstanceOf(SaidError);
    expect(readFileSync(join(target, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    expect(await entryOf(target)).not.toBe(await entryOf(aside));
  } finally {
    swap.mockRestore();
  }
});

function followAddress(copies: WorkingCopies, origin: string, branch: string) {
  // Only a follow order can change an existing task's address without changing its project.
  return copies.prepare(
    task,
    { origin },
    undefined,
    undefined,
    branch,
    undefined,
    undefined,
    undefined,
    true,
  );
}

it.each(["marked", "unmarked before the move", "unmarked after the move"])(
  "keeps the work computer's %s copy when its project changes address",
  async (when) => {
    const former = await service({ pool: false });
    const current = await service({ pool: false });
    const data = scratchDir("copy-work-address-");
    const copies = new WorkingCopies(data, { pool: false });
    const { dir, branch } = await copies.prepare(task, {
      origin: former.paths.defaultWorkspaceDir,
    });
    const entry = await entryOf(dir);
    const mark = join(entry, markName);
    writeFileSync(join(dir, "meter-notes.txt"), fixtureEdit);
    if (when === "unmarked before the move") rmSync(mark);
    const next = { origin: current.paths.defaultWorkspaceDir };
    await expect(followAddress(copies, next.origin, branch)).resolves.toMatchObject({
      dir,
      branch,
    });
    if (when === "unmarked after the move") rmSync(mark);
    await expect(copies.prepare(task, next, undefined, undefined, branch)).resolves.toMatchObject({
      dir,
      branch,
    });
    const remote = await git(dir, ["config", "--get", `branch.${branch}.remote`]);
    expect(await git(dir, ["remote", "get-url", remote])).toBe(next.origin);
    expect(await entryOf(dir)).toBe(entry);
    expect(readFileSync(join(dir, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
    expect(JSON.parse(readFileSync(mark, "utf8"))).toMatchObject({
      task,
      data: realpathSync(data),
    });
  },
);

it("keeps a legacy work-computer copy when a home-only project gains an address", async () => {
  const { paths } = await service({ pool: false });
  const source = paths.defaultWorkspaceDir;
  const head = await git(source, ["rev-parse", "HEAD"]);
  const data = scratchDir("copy-home-only-address-");
  const localId = "meter-project";
  const repos = join(data, "repos");
  mkdirSync(repos);
  const local = join(repos, `local-${localId}`);
  await git(repos, ["clone", "--quiet", "--bare", source, local]);
  await git(local, ["remote", "remove", "origin"]);
  const copies = new WorkingCopies(data, { pool: false });
  const { dir, branch } = await copies.prepare(
    task,
    undefined,
    head,
    undefined,
    undefined,
    undefined,
    localId,
  );
  const entry = await entryOf(dir);
  const mark = join(entry, markName);
  rmSync(mark);
  writeFileSync(join(dir, "meter-notes.txt"), fixtureEdit);
  await expect(followAddress(copies, source, branch)).resolves.toMatchObject({ dir, branch });
  const remote = await git(dir, ["config", "--get", `branch.${branch}.remote`]);
  expect(await git(dir, ["remote", "get-url", remote])).toBe(source);
  expect(await entryOf(dir)).toBe(entry);
  expect(readFileSync(join(dir, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  expect(JSON.parse(readFileSync(mark, "utf8"))).toMatchObject({ task });
});

it("refuses the work computer's unmarked replacement from another managed project clone", async () => {
  const { paths } = await service({ pool: false });
  const other = await service({ pool: false });
  const data = scratchDir("copy-work-other-managed-project-");
  const copies = new WorkingCopies(data, { pool: false });
  const project = { origin: paths.defaultWorkspaceDir };
  const originalCopy = await copies.prepare(task, project);
  const otherCopy = await copies.prepare("meter-calibration", {
    origin: other.paths.defaultWorkspaceDir,
  });
  const commonOf = (cwd: string) =>
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const original = await commonOf(originalCopy.dir);
  const foreign = await commonOf(otherCopy.dir);
  expect(dirname(realpathSync(original))).toBe(dirname(realpathSync(foreign)));
  expect(foreign).not.toBe(original);
  const cwd = originalCopy.dir;
  await git(original, ["worktree", "move", cwd, join(data, "original-copy")]);
  const entry = await addLegacyCopy(foreign, cwd);
  // An old branch claim can still be in this clone; its remote belongs to the other project.
  await markTaskBranch(foreign, originalCopy.branch, task);
  const config = join(foreign, "config");
  const before = readFileSync(config, "utf8");
  const attempt = await copies
    .prepare(task, project, undefined, undefined, originalCopy.branch)
    .then(
      () => "started",
      (error: unknown) => error,
    );
  expect(readFileSync(config, "utf8")).toBe(before);
  expect(readFileSync(join(cwd, "meter-notes.txt"), "utf8")).toBe(fixtureEdit);
  expect(existsSync(join(entry, markName))).toBe(false);
  expect(attempt).toBeInstanceOf(SaidError);
});
