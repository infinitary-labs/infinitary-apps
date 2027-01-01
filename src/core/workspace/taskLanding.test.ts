import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LocalMergeWay } from "@shared/localMergeWay";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { service } from "../../../tests/helpers/workspaceServices";
import * as gitCommands from "./git";
import { git } from "./git";
import { WorkspaceService } from "./workspaceService";

// Integration budget (docs/test-cohorts.md): real git on every case.
vi.setConfig({ testTimeout: 15_000 });

// Real git, not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/**
 * Issue #2844: a project setting that lets a person choose a local linear
 * history. A project that sets none keeps the merge commit, which the
 * tests above cover.
 */
describe("landTaskWork by the project's local merge way", () => {
  const story = { subject: "feat: the export", body: "It exports the meters." };

  /** A task with two commits, `main` moved on since it started. */
  async function diverged(localMergeWay: LocalMergeWay, id: string, ownClone = false) {
    const { paths } = await service();
    const workspace = new WorkspaceService(paths, {
      localMergeWay: () => localMergeWay,
      ownClone: () => ownClone,
    });
    const task = await workspace.createTaskWorktree(id);
    // The crewmate's own git: the app's refuses to commit in a task's clone.
    const commit = (file: string, text: string, message: string) => {
      writeFileSync(join(task.cwd, file), text);
      execFileSync("git", ["add", "-A"], { cwd: task.cwd });
      execFileSync("git", ["commit", "-qm", message], { cwd: task.cwd });
    };
    commit("export.txt", "rows\n", "feat: rows");
    commit("header.txt", "header\n", "fix: header");
    writeFileSync(join(task.repoDir, "elsewhere.txt"), "moved\n");
    await git(task.repoDir, ["add", "-A"]);
    await git(task.repoDir, ["commit", "-m", "chore: mainline moved"]);
    const head = await git(task.cwd, ["rev-parse", "HEAD"]);
    const main = await git(task.repoDir, ["rev-parse", "main"]);
    const authored = { head, ...story };
    return { workspace, task, head, main, authored: { ...task, authored } };
  }

  const history = (repo: string, from: string) =>
    git(repo, ["log", "--format=%s", `${from}..main`]);

  it("writes one commit with the change's words when the project squashes", async () => {
    const { workspace, task, main, authored } = await diverged("squash", "squash11");

    expect(await workspace.landTaskWork(authored)).toEqual({
      mode: "fast-forward",
      into: "main",
      landed: { sha: await git(task.repoDir, ["rev-parse", "main"]), from: main },
    });
    expect(await git(task.repoDir, ["log", "--format=%B", `${main}..main`])).toBe(
      "feat: the export\n\nIt exports the meters.",
    );
    expect(await git(task.repoDir, ["log", "-1", "--format=%P", "main"])).toBe(main);
    expect(await git(task.repoDir, ["ls-tree", "--name-only", "main"])).toBe(
      "README.md\nelsewhere.txt\nexport.txt\nheader.txt",
    );
    expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(
      await git(task.repoDir, ["rev-parse", "main"]),
    );
    expect(await git(task.cwd, ["status", "--porcelain"])).toBe("");
  });

  it("replays each commit and writes no merge commit when the project rebases", async () => {
    const { workspace, task, head, main, authored } = await diverged("rebase", "rebase11");

    expect((await workspace.landTaskWork(authored)).mode).toBe("fast-forward");
    expect(await history(task.repoDir, main)).toBe("fix: header\nfeat: rows");
    expect(await git(task.repoDir, ["rev-list", "--merges", "main"])).toBe("");
    expect(await git(task.repoDir, ["rev-parse", "main~2"])).toBe(main);
    expect(await git(task.cwd, ["rev-parse", "HEAD"])).not.toBe(head);
    expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(
      await git(task.repoDir, ["rev-parse", "main"]),
    );
  });

  it.each(["merge", "squash", "rebase"] as const)(
    "writes nothing the second time a task lands by %s",
    async (way) => {
      const { workspace, task, authored } = await diverged(way, `twice-${way}`);
      await workspace.landTaskWork(authored);
      const main = await git(task.repoDir, ["rev-parse", "main"]);
      const head = await git(task.cwd, ["rev-parse", "HEAD"]);

      expect(await workspace.landTaskWork(task)).toEqual({ mode: "fast-forward", into: "main" });
      expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
      expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(head);
    },
  );

  it.each(["squash", "rebase"] as const)(
    "refuses to %s a task folder with work not committed, moving neither branch",
    async (way) => {
      const { workspace, task, head, main, authored } = await diverged(way, `dirty-${way}`);
      writeFileSync(join(task.cwd, "export.txt"), "uncommitted\n");

      await expect(workspace.landTaskWork(authored)).rejects.toThrow(
        "The task's worktree has uncommitted changes; commit or stash them first.",
      );
      expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
      expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(head);
    },
  );

  it.each(["squash", "rebase"] as const)(
    "lands by %s beside a file git does not track, leaving the file there",
    async (way) => {
      const { workspace, task, authored } = await diverged(way, `untracked-${way}`);
      writeFileSync(join(task.cwd, "scratch.txt"), "notes\n");

      await workspace.landTaskWork(authored);
      expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(
        await git(task.repoDir, ["rev-parse", "main"]),
      );
      expect(await git(task.cwd, ["status", "--porcelain"])).toBe("?? scratch.txt");
    },
  );

  // A container task works in a clone of its own, which the project's `worktree list` does not show.
  it.each(["squash", "rebase"] as const)(
    "brings the task's own clone along when the project lands by %s",
    async (way) => {
      const { workspace, task, authored } = await diverged(way, `clone-${way}`, true);
      await workspace.landTaskWork(authored);
      const main = await git(task.repoDir, ["rev-parse", "main"]);
      expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(main);

      expect(await workspace.landTaskWork(task)).toEqual({ mode: "fast-forward", into: "main" });
      expect(await git(task.repoDir, ["rev-parse", task.branch])).toBe(main);
      expect((await workspace.taskWorkStatus(task)).unlandedCommits).toBe(0);
    },
  );

  it("names the task's commits in a squash that has no story", async () => {
    const { workspace, task, main } = await diverged("squash", "plain111");

    await workspace.landTaskWork(task);
    expect(await git(task.repoDir, ["log", "--format=%B", `${main}..main`])).toBe(
      "integrate task work\n\n- feat: rows\n- fix: header",
    );
  });

  it.each(["squash", "rebase"] as const)(
    "returns a conflict to the author when the project would %s, moving neither branch",
    async (way) => {
      const { workspace, task, authored } = await diverged(way, `clash-${way}`);
      writeFileSync(join(task.repoDir, "export.txt"), "other rows\n");
      await git(task.repoDir, ["add", "-A"]);
      await git(task.repoDir, ["commit", "-m", "chore: clash"]);
      const main = await git(task.repoDir, ["rev-parse", "main"]);
      const head = authored.authored.head;

      await expect(workspace.landTaskWork(authored)).rejects.toMatchObject({
        clash: { into: "main", target: main, head, files: ["export.txt"] },
      });
      expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
      expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(head);
      expect(await git(task.cwd, ["status", "--porcelain"])).toBe("");
    },
  );

  it.each(["squash", "rebase"] as const)(
    "lands by %s beside a project folder on another branch, leaving the folder alone",
    async (way) => {
      const { workspace, task, main, authored } = await diverged(way, `beside-${way}`);
      await git(task.repoDir, ["checkout", "--quiet", "-b", "chapter-1"]);
      const chapter = await git(task.repoDir, ["rev-parse", "HEAD"]);

      expect((await workspace.landTaskWork(authored)).mode).toBe("fast-forward");
      expect(await git(task.repoDir, ["rev-list", "--merges", "main"])).toBe("");
      expect(await git(task.repoDir, ["rev-parse", way === "rebase" ? "main~2" : "main~1"])).toBe(
        main,
      );
      expect(await git(task.repoDir, ["rev-parse", "HEAD"])).toBe(chapter);
      expect(await git(task.repoDir, ["status", "--porcelain"])).toBe("");
    },
  );

  it("lands no merge commit by rebase when the task branch merged main into itself", async () => {
    const { workspace, task, authored } = await diverged("rebase", "merged11");
    await git(task.cwd, ["merge", "--quiet", "--no-ff", "-m", "chore: bring main in", "main"]);
    const head = await git(task.cwd, ["rev-parse", "HEAD"]);

    await workspace.landTaskWork({ ...authored, authored: { ...authored.authored, head } });
    expect(await git(task.repoDir, ["rev-list", "--merges", "main"])).toBe("");
  });

  // A replay that succeeds can still drop work: git leaves out each merge
  // commit, and a commit whose patch main once held.
  it.each([
    [
      "an edit made only inside the task's merge of main",
      async (task: { cwd: string; repoDir: string }) => {
        await git(task.cwd, ["merge", "--quiet", "--no-ff", "--no-commit", "main"]);
        writeFileSync(join(task.cwd, "fix.txt"), "fitted to main\n");
        await git(task.cwd, ["add", "-A"]);
        await git(task.cwd, ["commit", "-m", "chore: bring main in"]);
      },
      "fix.txt",
    ],
    [
      "a commit main took and then reverted",
      async (task: { cwd: string; repoDir: string }) => {
        await git(task.repoDir, ["cherry-pick", await git(task.cwd, ["rev-parse", "HEAD"])]);
        await git(task.repoDir, ["revert", "--no-edit", "HEAD"]);
      },
      "header.txt",
    ],
  ])("refuses a rebase that would drop %s", async (_, arrange, file) => {
    const { workspace, task, authored } = await diverged("rebase", "lost1111");
    await arrange(task);
    const head = await git(task.cwd, ["rev-parse", "HEAD"]);
    const main = await git(task.repoDir, ["rev-parse", "main"]);

    await expect(
      workspace.landTaskWork({ ...authored, authored: { ...authored.authored, head } }),
    ).rejects.toMatchObject({ clash: { files: [file], way: "rebase" } });
    expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
    expect(await git(task.cwd, ["rev-parse", "HEAD"])).toBe(head);
  });

  // `rebase.updateRefs` and `rebase.rebaseMerges` are a person's own settings.
  it("moves no other branch in a project set to update refs and keep merges", async () => {
    const { workspace, task, head, authored } = await diverged("rebase", "refs1111");
    await git(task.repoDir, ["config", "rebase.updateRefs", "true"]);
    await git(task.repoDir, ["config", "rebase.rebaseMerges", "true"]);
    const marked = await git(task.repoDir, ["rev-parse", `${head}~1`]);
    await git(task.repoDir, ["branch", "bookmark", marked]);

    await workspace.landTaskWork(authored);
    expect(await git(task.repoDir, ["rev-parse", "bookmark"])).toBe(marked);
  });

  it("asks a rebasing project's author to rebase past a clash, not to merge", async () => {
    const { workspace, task, authored } = await diverged("rebase", "clash111");
    writeFileSync(join(task.repoDir, "export.txt"), "other\n");
    await git(task.repoDir, ["add", "-A"]);
    await git(task.repoDir, ["commit", "-m", "feat: other rows"]);

    await expect(workspace.landTaskWork(authored)).rejects.toThrow(
      /Rebase the task branch onto it rather than merging it in/,
    );
  });

  it("replays a branch whose task folder is already gone", async () => {
    const { workspace, task, head, main, authored } = await diverged("rebase", "gone1111");
    await git(task.repoDir, ["worktree", "remove", "--force", task.cwd]);

    await workspace.landTaskWork(authored);
    expect(await history(task.repoDir, main)).toBe("fix: header\nfeat: rows");
    expect(await git(task.repoDir, ["rev-parse", task.branch])).not.toBe(head);
    expect(await git(task.repoDir, ["worktree", "list", "--porcelain"])).not.toContain(
      "infinitary-land-",
    );
  });

  it("says a rebase git would not start did not run, not that it clashed", async () => {
    const { workspace, task, head, main, authored } = await diverged("rebase", "hooked11");
    const run = gitCommands.git;
    const commands = vi.spyOn(gitCommands, "git").mockImplementation((dir, args, options) =>
      // An unknown option is a refusal git makes before it replays anything.
      run(dir, args.includes("rebase") ? [...args, "--unsupported-option"] : args, options),
    );
    onTestFinished(() => commands.mockRestore());

    await expect(workspace.landTaskWork(authored)).rejects.toThrow(
      /^Git could not rebase \S+ onto main, and nothing of the rebase is left in /,
    );
    expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
    expect(await git(task.repoDir, ["rev-parse", task.branch])).toBe(head);
  });

  it("refuses a git lock held in the task's folder, not as a conflict", async () => {
    const { workspace, task, main, authored } = await diverged("rebase", "locked11");
    const lock = resolve(task.cwd, await git(task.cwd, ["rev-parse", "--git-path", "index.lock"]));
    writeFileSync(lock, "");

    const failure = await workspace.landTaskWork(authored).then(
      () => new Error("the landing went through"),
      (error: Error) => error,
    );
    expect(failure.message).toMatch(/holds index\.lock/);
    expect(failure.message).not.toMatch(/conflict/);
    expect(await git(task.repoDir, ["rev-parse", "main"])).toBe(main);
  });
});
