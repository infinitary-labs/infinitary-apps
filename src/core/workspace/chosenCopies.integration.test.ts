/**
 * Working copies in a folder the person chose, on real git: where a copy is
 * made, what a quit half-way leaves, and that nothing outside the app's data
 * folder is ever deleted but its own entries in git.
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CopyStays } from "../computers/copies";
import { homeCopies } from "../computers/homeCopies";
import { appPathsFor } from "../paths";
import { COPY_MARK, CopyPlaces } from "./copyPlaces";
import { git, withWorktreeFiles } from "./git";
import { NODE_MODULES_LEADS_OUT } from "./linkOut";
import { WorkspaceService } from "./workspaceService";

// Integration budget (docs/test-cohorts.md): each case chains real git worktree commands.
vi.setConfig({ testTimeout: 15_000 });

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** What happens just before the app's next rename out of a path, for what another program does in that moment. */
const before = vi.hoisted(() => ({
  rename: null as null | ((from: string, to: string) => void),
}));
/** What happens just after the app's `left`th look at `at` that finds nothing there. */
const after = vi.hoisted(() => ({
  at: "",
  left: 0,
  act: () => {},
}));
/** A folder the app reads as another disk's, since a test cannot mount one. */
const mounted = vi.hoisted(() => ({ at: "" }));
vi.mock("../plainFs", async (importOriginal) => {
  const real = await importOriginal<typeof import("../plainFs")>();
  const looked = (path: string) => {
    if (path !== after.at) return;
    after.left -= 1;
    if (after.left === 0) after.act();
  };
  const thenLooked =
    <T>(look: (path: string) => Promise<T>) =>
    (path: string) =>
      look(path).catch((caught) => {
        looked(path);
        throw caught;
      });
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const act = before.rename;
      before.rename = null;
      try {
        act?.(from, to);
      } catch (caught) {
        if ((caught as Error).message === "not this one") before.rename = act;
        else throw caught;
      }
      return real.rename(from, to);
    },
    lstat: thenLooked(async (path: string) => {
      const stat = await real.lstat(path);
      if (path === mounted.at) stat.dev += 1;
      return stat;
    }),
    realpath: thenLooked((path: string) => real.realpath(path)),
    pathExists: async (path: string) => {
      const found = await real.pathExists(path);
      if (!found) looked(path);
      return found;
    },
  };
});
afterEach(() => {
  before.rename = null;
  after.at = "";
  mounted.at = "";
});

/** Runs `act` before the app's rename from `path`, whichever renames come first. */
const beforeRenameOf = (path: string, act: (to: string) => void) => {
  before.rename = (from, to) => {
    if (from !== path) throw new Error("not this one");
    act(to);
  };
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const quit = () => {
  throw new Error("quit");
};

async function repository(path: string) {
  mkdirSync(path, { recursive: true });
  await git(path, ["init", "--quiet", "-b", "main"]);
  await git(path, ["config", "maintenance.auto", "false"]);
  writeFileSync(join(path, "readme.md"), "hello\n");
  writeFileSync(join(path, ".gitignore"), ".worktrees/\nignored.txt\n");
  await git(path, ["add", "."]);
  await git(path, ["commit", "--quiet", "-m", "first"]);
  return path;
}

async function setup(options: { chosen?: boolean } = {}) {
  const root = realpathSync(scratchDir("infinitary-chosen-"));
  const at = (...names: string[]) => join(root, ...names);
  const paths = appPathsFor(at("data"));
  for (const dir of ["data", "copies", "other"]) mkdirSync(at(dir), { recursive: true });
  mkdirSync(paths.worktreesDir, { recursive: true });
  const repo = await repository(at("code", "shop"));
  const projects = [{ name: "shop", path: repo }];
  const places = new CopyPlaces({
    file: paths.workingCopiesFile,
    dataDir: at("data"),
    worktreesDir: paths.worktreesDir,
    projects: () => projects,
  });
  if (options.chosen !== false) await places.choose(at("copies"));
  const workspace = new WorkspaceService(paths, { pool: false, copyPlaces: places });
  const target = at("copies", "shop", "t1");
  const home = join(paths.worktreesDir, "t1");
  const entryOf = (copy: string) =>
    readFileSync(join(copy, ".git"), "utf8").trim().slice("gitdir: ".length);
  /** Every working copy git lists for the project, the project itself and the app's seeds left out. */
  const listed = async (from = repo) =>
    (await git(from, ["worktree", "list", "--porcelain"]))
      .split("\n")
      .filter((line) => line.startsWith("worktree "))
      .map((line) => line.slice("worktree ".length))
      .slice(1)
      .filter((path) => !path.includes("/worktree-seeds/"));
  return { root, at, paths, repo, projects, places, workspace, target, home, entryOf, listed };
}

/** A worktree of another tool's with a file only it has. */
async function othersWorktree(repo: string, path: string) {
  await git(repo, ["worktree", "add", "--quiet", "-b", `other-${basename(path)}`, path]);
  writeFileSync(join(path, "untracked.txt"), "only here\n");
  return path;
}

/** Puts the other tool's worktree at `path`, as `git worktree move` would, in one step. */
function putWorktree(theirs: string, path: string) {
  const entry = readFileSync(join(theirs, ".git"), "utf8").trim().slice("gitdir: ".length);
  renameSync(theirs, path);
  writeFileSync(join(entry, "gitdir"), `${join(path, ".git")}\n`);
}

const expectWorks = async (worktree: string) => {
  expect(readFileSync(join(worktree, "untracked.txt"), "utf8")).toBe("only here\n");
  expect(await git(worktree, ["status", "--porcelain"])).toContain("untracked.txt");
};

describe("a copy in a chosen folder", () => {
  it("is made there, reused on a restart, and removed with its branch when its task closes", async () => {
    const { workspace, repo, target, home, listed, places, paths } = await setup();
    const made = await workspace.createTaskWorktree("t1", repo);
    expect(made.cwd).toBe(target);
    expect(existsSync(home)).toBe(false);
    expect(await listed()).toEqual([target]);
    writeFileSync(join(target, "mine.txt"), "work\n");

    await places.choose(null);
    const again = await workspace.createTaskWorktree(
      "t1",
      repo,
      undefined,
      undefined,
      undefined,
      undefined,
      { recorded: target },
    );
    expect(again).toMatchObject({ cwd: target, branch: made.branch });
    expect(readFileSync(join(target, "mine.txt"), "utf8")).toBe("work\n");
    expect((await workspace.createTaskWorktree("t2", repo)).cwd).toBe(
      join(paths.worktreesDir, "t2"),
    );

    await workspace.removeTaskWorktree(again);
    expect(existsSync(target)).toBe(false);
    expect(await listed()).toEqual([join(paths.worktreesDir, "t2")]);
    expect(await git(repo, ["branch", "--list", made.branch])).toBe("");
  });

  it("whose folder was deleted by hand leaves no entry and no branch once its task closes", async () => {
    const { workspace, repo, target, listed } = await setup();
    const made = await workspace.createTaskWorktree("t1", repo);
    rmSync(target, { recursive: true });
    await workspace.removeTaskWorktree(made);
    expect(await listed()).toEqual([]);
    expect(await git(repo, ["branch", "--list", made.branch])).toBe("");
  });

  it("works for a project that is itself a linked worktree", async () => {
    const { workspace, repo, at, projects, listed } = await setup();
    const linked = await othersWorktree(repo, at("code", "linked"));
    projects.push({ name: "linked", path: linked });
    const target = at("copies", "linked", "t1");
    const made = await workspace.createTaskWorktree("t1", linked);
    expect(made.cwd).toBe(target);
    const again = await workspace.createTaskWorktree("t1", linked);
    expect(again.cwd).toBe(target);
    await workspace.removeTaskWorktree(again);
    expect(existsSync(target)).toBe(false);
    expect(await listed()).toEqual([linked]);
    await expectWorks(linked);
  });

  it("goes side by side for two projects with one folder name", async () => {
    const { workspace, repo, at, projects } = await setup();
    const second = await repository(at("second", "shop"));
    projects.push({ name: "shop 2", path: second });
    const [a, b] = [
      await workspace.createTaskWorktree("t1", repo),
      await workspace.createTaskWorktree("t2", second),
    ];
    expect(readdirSync(at("copies", "shop")).sort()).toEqual(["t1", "t2"]);
    await workspace.removeTaskWorktree(a);
    expect(existsSync(b.cwd)).toBe(true);
    expect(await git(b.cwd, ["status", "--porcelain"])).toBe("");
  });

  it.each(["node_modules", "packages/web/node_modules"])(
    "has no install run through a %s that links into another tool's worktree there",
    async (place) => {
      const { paths, places, repo, at } = await setup();
      writeFileSync(join(repo, ".gitignore"), "node_modules\n");
      writeFileSync(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      await git(repo, ["add", "."]);
      await git(repo, ["commit", "--quiet", "-m", "lockfile"]);
      const theirs = join(await othersWorktree(repo, at("copies", "theirs")), "node_modules");
      mkdirSync(theirs);
      writeFileSync(join(theirs, "mine.js"), "kept by hand\n");
      // Writes and deletes in its dependency folder, as an install does.
      const pnpm = at("pnpm.sh");
      const clears = `rm -f "${place}/mine.js" && echo new > "${place}/installed.js"`;
      writeFileSync(pnpm, `#!/bin/sh\nmkdir -p "${place}" && ${clears}\n`, { mode: 0o755 });
      const workspace = new WorkspaceService(paths, { copyPlaces: places, pnpm });

      const linked = await workspace.createTaskWorktree("t1", repo);
      expect(linked.cwd).toBe(at("copies", "shop", "t1"));
      mkdirSync(dirname(join(linked.cwd, place)), { recursive: true });
      symlinkSync(theirs, join(linked.cwd, place));
      expect(await workspace.installDependencies(linked.cwd)).toMatchObject({
        outcome: "failed",
        error: NODE_MODULES_LEADS_OUT,
      });
      await workspace.removeTaskWorktree(linked);
      expect(existsSync(linked.cwd)).toBe(false);

      const plain = await workspace.createTaskWorktree("t2", repo);
      expect(existsSync(join(plain.cwd, place))).toBe(false);
      expect((await workspace.installDependencies(plain.cwd)).outcome).toBe("offline");
      expect(readdirSync(join(plain.cwd, place))).toEqual(["installed.js"]);
      await workspace.deletionsSettled();
      expect(readdirSync(theirs)).toEqual(["mine.js"]);
    },
  );
});

describe("a quit half-way", () => {
  it("before the move leaves the copy at home, and never touches what then stands at its place", async () => {
    const { workspace, repo, target, home, entryOf } = await setup();
    beforeRenameOf(home, quit);
    await expect(workspace.createTaskWorktree("t1", repo)).rejects.toThrow(
      m.projectsCopiesMoveFailed({ path: target }),
    );
    // A quit has no time to point the entry home again, as the failed move did.
    const entry = entryOf(home);
    writeFileSync(join(entry, "gitdir"), `${join(target, ".git")}\n`);
    writeFileSync(
      join(entry, COPY_MARK),
      JSON.stringify({ task: "t1", path: target, data: realpathSync(join(home, "../..")) }),
    );
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "theirs.txt"), "theirs\n");
    writeFileSync(join(home, "mine.txt"), "work\n");

    const again = await workspace
      .createTaskWorktree("t1", repo, undefined, undefined, undefined, undefined, {
        recorded: target,
      })
      .catch((caught: Error) => caught.message);
    expect(again).toBe(m.projectsCopiesTaken({ path: target }));
    expect(readdirSync(target)).toEqual(["theirs.txt"]);
    expect(readFileSync(join(home, "mine.txt"), "utf8")).toBe("work\n");
  });

  it("after the move and before the task was saved leaves a copy the next start uses", async () => {
    for (const next of ["same", "default", "another"] as const) {
      const { workspace, repo, target, home, places, at, listed } = await setup();
      await workspace.createTaskWorktree("t1", repo);
      writeFileSync(join(target, "mine.txt"), "work\n");
      if (next === "default") await places.choose(null);
      if (next === "another") await places.choose(at("other"));
      const again = await workspace.createTaskWorktree("t1", repo);
      expect(again.cwd, next).toBe(target);
      expect(readFileSync(join(target, "mine.txt"), "utf8")).toBe("work\n");
      expect(existsSync(home)).toBe(false);
      expect(await listed()).toEqual([target]);
    }
  });
});

describe("something else in the copy's place", () => {
  type Replace = (repo: string, target: string, at: (...names: string[]) => string) => void;
  const replacements: Record<string, { put: Replace; intact: (target: string) => Promise<void> }> =
    {
      "plain files": {
        put: (_repo, target) => {
          mkdirSync(target);
          writeFileSync(join(target, "untracked.txt"), "only here\n");
        },
        intact: async (target) => {
          expect(readdirSync(target)).toEqual(["untracked.txt"]);
        },
      },
      "a link": {
        put: (_repo, target, at) => {
          writeFileSync(at("other", "untracked.txt"), "only here\n");
          symlinkSync(at("other"), target);
        },
        intact: async (target) => {
          expect(lstatSync(target).isSymbolicLink()).toBe(true);
          expect(readFileSync(join(target, "untracked.txt"), "utf8")).toBe("only here\n");
        },
      },
      "another worktree": {
        put: (_repo, target, at) => putWorktree(at("other", "theirs"), target),
        intact: expectWorks,
      },
    };

  for (const [what, { put, intact }] of Object.entries(replacements)) {
    it(`${what}, before the check: neither used nor removed`, async () => {
      const { workspace, repo, target, at } = await setup();
      if (what === "another worktree") await othersWorktree(repo, at("other", "theirs"));
      const made = await workspace.createTaskWorktree("t1", repo);
      rmSync(target, { recursive: true });
      put(repo, target, at);
      await expect(
        workspace.createTaskWorktree("t1", repo, undefined, undefined, undefined, undefined, {
          recorded: target,
        }),
      ).rejects.toThrow(m.projectsCopiesTaken({ path: target }));
      await intact(target);
      await workspace.removeTaskWorktree(made);
      await intact(target);
    });

    it(`${what}, between the check and the move home: goes straight back`, async () => {
      const { workspace, repo, target, home, at } = await setup();
      if (what === "another worktree") await othersWorktree(repo, at("other", "theirs"));
      const made = await workspace.createTaskWorktree("t1", repo);
      let swapped = false;
      beforeRenameOf(target, () => {
        swapped = true;
        rmSync(target, { recursive: true });
        put(repo, target, at);
      });
      await expect(workspace.removeTaskWorktree(made)).rejects.toThrow(CopyStays);
      expect(swapped).toBe(true);
      await intact(target);
      expect(existsSync(home)).toBe(false);
    });
  }
});

/**
 * Issue #3132: the app only touches a copy whose mark and links still match.
 * Each thing that can stand in the copy's place meets everything the app does
 * with a task's copy, and is as it was after each, with nothing of it saved.
 */
describe("what is not the task's, in its copy's place", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const standing: Record<string, (world: World) => unknown> = {
    "plain files": ({ target }) => mkdirSync(target),
    "a link to a folder": ({ target, at }) => symlinkSync(at("other"), target),
    "another tool's worktree": ({ repo, target }) =>
      git(repo, ["worktree", "add", "--quiet", "-b", "theirs", target]),
    "another tool's worktree with no branch": ({ repo, target }) =>
      git(repo, ["worktree", "add", "--quiet", "--detach", target]),
    "a repository of its own": ({ target }) => repository(target),
    "another task's copy": async ({ workspace, repo, target }) => {
      const { cwd } = await workspace.createTaskWorktree("t2", repo);
      await git(repo, ["worktree", "move", cwd, target]);
    },
    "the copy without its mark": async ({ repo, target, entryOf, workspace }) => {
      await workspace.createTaskWorktree("t1", repo);
      rmSync(join(entryOf(target), COPY_MARK));
    },
  };
  type Made = Awaited<ReturnType<WorkspaceService["createTaskWorktree"]>>;
  const notItsOwn = "is not this task's own working copy";
  const kept = {
    path: "untracked.txt",
    fileDigest: sha256("only here\n"),
    commit: null,
    dirty: true,
  };
  const checked = (workspace: WorkspaceService, made: Made) =>
    homeCopies(workspace, async () => made).checkFiles("t1", [kept]);
  /** Everything the app does with a task's copy, and what each answers of one that is not the task's. */
  const acts: Record<string, (workspace: WorkspaceService, made: Made) => Promise<unknown>> = {
    "a reading": (workspace, made) =>
      expect(workspace.taskWorkStatus(made)).resolves.toEqual({ dirty: false, unlandedCommits: 0 }),
    "a strict reading": (workspace, made) =>
      expect(workspace.taskWorkStatus(made, { strict: true })).rejects.toThrow(notItsOwn),
    "a check of a kept file": (workspace, made) =>
      expect(checked(workspace, made)).resolves.toMatchObject([{ state: "unknown" }]),
    "a save": (workspace, made) =>
      expect(workspace.keepUnlandedWork(made, { keepAlways: true })).rejects.toThrow(notItsOwn),
    "a close": (workspace, made) =>
      expect(workspace.retireTaskWorktree(made)).resolves.toEqual({
        outcome: "kept",
        reason: expect.stringContaining(notItsOwn),
        why: "replaced",
      }),
    "a discard": (workspace, made) =>
      expect(workspace.removeTaskWorktree(made)).resolves.toBeUndefined(),
    "a new start": (workspace, made) =>
      expect(
        workspace.createTaskWorktree(
          "t1",
          made.repoDir,
          undefined,
          undefined,
          undefined,
          undefined,
          { recorded: made.cwd },
        ),
      ).rejects.toThrow(m.projectsCopiesTaken({ path: made.cwd })),
  };
  const saved = async (repo: string) => {
    const refs = await git(repo, ["for-each-ref", "--format=%(refname)", "refs/infinitary/kept"]);
    const files = refs.split("\n").filter(Boolean);
    return Promise.all(files.map((ref) => git(repo, ["ls-tree", "-r", "--name-only", ref])));
  };

  it.each(Object.entries(standing))(
    "%s: never read, saved, changed or removed",
    async (_what, put) => {
      const world = await setup();
      const { workspace, repo, target } = world;
      const made = await workspace.createTaskWorktree("t1", repo);
      rmSync(target, { recursive: true });
      await git(repo, ["worktree", "prune"]);
      await put(world);
      writeFileSync(join(target, "untracked.txt"), "only here\n");
      const link = lstatSync(target).ino;
      const files = readdirSync(target).sort();

      for (const [act, run] of Object.entries(acts)) {
        await run(workspace, made);
        expect(lstatSync(target).ino, act).toBe(link);
        expect(readdirSync(target).sort(), act).toEqual(files);
        expect(readFileSync(join(target, "untracked.txt"), "utf8"), act).toBe("only here\n");
        expect((await saved(repo)).join("\n"), act).not.toContain("untracked.txt");
      }
    },
  );

  // The copy is gone when the app looks, and another tool's worktree appears before its next step.
  const readings: Record<string, (workspace: WorkspaceService, made: Made) => Promise<unknown>> = {
    "a reading": acts["a reading"] as (typeof acts)[string],
    "a save": (workspace, made) => workspace.keepUnlandedWork(made).catch(() => null),
    "a close": (workspace, made) => workspace.retireTaskWorktree(made).catch(() => null),
    "a discard": (workspace, made) => workspace.removeTaskWorktree(made).catch(() => null),
  };
  it.each(Object.entries(readings))(
    "another tool's worktree that appears while %s finds the copy gone: never read, saved or removed",
    async (_act, run) => {
      let looks = 0;
      for (let appeared = true; appeared; looks += 1) {
        const { workspace, repo, target, at } = await setup();
        const theirs = await othersWorktree(repo, at("other", "theirs"));
        const made = await workspace.createTaskWorktree("t1", repo);
        rmSync(target, { recursive: true });
        appeared = false;
        Object.assign(after, {
          at: target,
          left: looks + 1,
          act: () => {
            appeared = true;
            putWorktree(theirs, target);
          },
        });
        await run(workspace, made);
        await workspace.deletionsSettled();
        after.at = "";
        await expectWorks(appeared ? target : theirs);
        expect((await saved(repo)).join("\n"), `look ${looks + 1}`).not.toContain("untracked.txt");
      }
      // The last round came after the app's last look.
      expect(looks).toBeGreaterThan(1);
    },
  );
});

/**
 * Issue #3132: the choice is for new copies, and those already made stay where
 * they are until their tasks close. So whatever became of the choice, a task
 * whose copy is whole starts again in it, and only a new copy asks the folder.
 */
describe("a task that has its copy, whatever became of the chosen folder", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const choices: Record<string, (world: World) => unknown> = {
    "taken away": async ({ places, at }) => {
      await places.choose(at("other"));
      renameSync(at("other"), at("away"));
    },
    "not writable": async ({ places, at }) => {
      await places.choose(at("other"));
      chmodSync(at("other"), 0o500);
      onTestFinished(() => chmodSync(at("other"), 0o700));
    },
    "in a choice that cannot be read": ({ paths }) => writeFileSync(paths.workingCopiesFile, "{"),
  };
  const cases = Object.entries(choices).flatMap(([what, become]) =>
    (["the data folder", "a chosen folder"] as const).map((from) => ({ what, from, become })),
  );
  it.each(cases)("$what, with its copy in $from: starts again there", async (one) => {
    const world = await setup({ chosen: one.from === "a chosen folder" });
    const { workspace, repo, places, at, listed } = world;
    const made = await workspace.createTaskWorktree("t1", repo);
    if (one.from === "the data folder") await places.choose(at("copies"));
    writeFileSync(join(made.cwd, "mine.txt"), "work\n");
    await one.become(world);
    const again = await workspace.createTaskWorktree(
      "t1",
      repo,
      undefined,
      undefined,
      undefined,
      undefined,
      { recorded: made.cwd },
    );
    expect(again).toMatchObject({ cwd: made.cwd, branch: made.branch });
    expect(readFileSync(join(made.cwd, "mine.txt"), "utf8")).toBe("work\n");
    await expect(workspace.createTaskWorktree("t2", repo)).rejects.toThrow();
    expect(await listed()).toEqual([made.cwd]);
  });
});

it("uses no unmarked worktree on the task's branch, though its project's folder is named worktrees", async () => {
  const { workspace, at, projects } = await setup();
  const repo = await repository(at("code", "worktrees"));
  projects.push({ name: "worktrees", path: repo });
  const { cwd, branch } = await workspace.createTaskWorktree("t1", repo);
  expect(cwd).toBe(at("copies", "worktrees", "t1"));
  await git(repo, ["worktree", "remove", "--force", cwd]);
  await git(repo, ["worktree", "add", "--quiet", cwd, branch]);
  writeFileSync(join(cwd, "untracked.txt"), "only here\n");
  await expect(
    workspace.createTaskWorktree("t1", repo, undefined, undefined, undefined, undefined, {
      recorded: cwd,
    }),
  ).rejects.toThrow(m.projectsCopiesTaken({ path: cwd }));
  await expectWorks(cwd);
});

describe("a start whose place is taken or whose move fails", () => {
  const taken: Record<string, (target: string) => void> = {
    "an empty folder": (target) => mkdirSync(target, { recursive: true }),
    "a folder with files": (target) => {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "theirs.txt"), "theirs\n");
    },
    "a dangling link": (target) => {
      mkdirSync(join(target, ".."), { recursive: true });
      symlinkSync("/nowhere/at/all", target);
    },
  };
  for (const [what, put] of Object.entries(taken)) {
    it(`${what} there: refused before any copy is made, and works once it is gone`, async () => {
      const { workspace, repo, target, home, listed } = await setup();
      put(target);
      await expect(workspace.createTaskWorktree("t1", repo)).rejects.toThrow(
        m.projectsCopiesTaken({ path: target }),
      );
      expect(lstatSync(target)).toBeTruthy();
      expect(existsSync(home)).toBe(false);
      expect(await listed()).toEqual([]);
      renameSync(target, `${target}-moved`);
      expect((await workspace.createTaskWorktree("t1", repo)).cwd).toBe(target);
    });
  }

  it("a folder with files that appears just before the move: left alone, and the start works once it is gone", async () => {
    const { workspace, repo, target, home, listed } = await setup();
    beforeRenameOf(home, () => taken["a folder with files"]?.(target));
    await expect(workspace.createTaskWorktree("t1", repo)).rejects.toThrow(
      m.projectsCopiesTaken({ path: target }),
    );
    expect(readdirSync(target)).toEqual(["theirs.txt"]);
    // The copy stays at home, whole, with git pointing at it.
    expect(await git(home, ["status", "--porcelain"])).toBe("");
    expect(await listed()).toEqual([home]);
    renameSync(target, `${target}-moved`);
    const again = await workspace.createTaskWorktree("t1", repo);
    expect(await git(again.cwd, ["status", "--porcelain"])).toBe("");
    expect(readFileSync(join(`${target}-moved`, "theirs.txt"), "utf8")).toBe("theirs\n");
  });

  it("git's own entry cannot be written: fails, and nothing is left in the chosen folder", async () => {
    const { workspace, repo, target, home, entryOf, places } = await setup({ chosen: false });
    mkdirSync(join(target, ".."));
    await workspace.createTaskWorktree("t1", repo);
    const entry = entryOf(home);
    chmodSync(join(entry, "gitdir"), 0o400);
    chmodSync(entry, 0o500);
    await expect(places.moveOut(repo, "t1", target)).rejects.toThrow(
      m.projectsCopiesMoveFailed({ path: target }),
    );
    chmodSync(entry, 0o700);
    chmodSync(join(entry, "gitdir"), 0o600);
    expect(existsSync(target)).toBe(false);
    expect(await git(home, ["status", "--porcelain"])).toBe("");
  });

  it("the check after the move fails: the start fails and what is there stays", async () => {
    const { workspace, repo, target, home, entryOf } = await setup();
    beforeRenameOf(home, () => writeFileSync(join(entryOf(home), COPY_MARK), "{}"));
    await expect(workspace.createTaskWorktree("t1", repo)).rejects.toThrow(
      m.projectsCopiesTaken({ path: target }),
    );
    expect(readFileSync(join(target, "readme.md"), "utf8")).toBe("hello\n");
  });
});

describe("what a close leaves alone", () => {
  it("a copy that holds another worktree, though git ignores where it is", async () => {
    for (const chosen of [true, false]) {
      const { workspace, repo, places, at, target, home } = await setup({ chosen });
      const made = await workspace.createTaskWorktree("t1", repo);
      if (!chosen) await places.choose(at("copies"));
      expect(made.cwd).toBe(chosen ? target : home);
      const inner = await othersWorktree(repo, join(made.cwd, ".worktrees", "other"));
      expect(await git(made.cwd, ["status", "--porcelain"])).toBe("");
      expect(await workspace.retireTaskWorktree(made)).toMatchObject({ outcome: "kept" });
      await expect(workspace.removeTaskWorktree(made)).rejects.toThrow(CopyStays);
      await expectWorks(inner);
      expect(await git(repo, ["branch", "--list", made.branch])).toContain(made.branch);
    }
  });

  it("another tool's worktree that is away for a while, with a folder chosen and after Use default", async () => {
    const { workspace, repo, at, places, listed } = await setup();
    const theirs = await othersWorktree(repo, at("other", "theirs"));
    for (const folder of [at("copies"), null]) {
      await places.choose(folder);
      renameSync(theirs, at("away"));
      const made = await workspace.createTaskWorktree(folder ? "t1" : "t2", repo);
      await workspace.removeTaskWorktree(made);
      renameSync(at("away"), theirs);
      expect(await listed()).toEqual([theirs]);
      await expectWorks(theirs);
    }
  });

  it("another tool's worktree that is away when a folder is first chosen while a prune waits its turn", async () => {
    const { workspace, repo, at, places, listed } = await setup({ chosen: false });
    const theirs = await othersWorktree(repo, at("other", "theirs"));
    renameSync(theirs, at("away"));
    let pruned: Promise<void> | undefined;
    await withWorktreeFiles(repo, async () => {
      pruned = workspace.forgetMissingCopies(repo);
      await places.choose(at("copies"));
    });
    await pruned;
    renameSync(at("away"), theirs);
    expect(await listed()).toEqual([theirs]);
    await expectWorks(theirs);
  });

  const inside: Record<string, (dir: string) => unknown> = {
    "a whole repository": (dir) => repository(dir),
    "a folder that cannot be read": (dir) => {
      chmodSync(dir, 0o000);
      onTestFinished(() => {
        if (existsSync(dir)) chmodSync(dir, 0o700);
      });
    },
    "a mounted volume": (dir) => {
      mounted.at = dir;
    },
  };
  it.each(Object.entries(inside))("a copy that holds %s", async (_what, put) => {
    const { workspace, repo, target } = await setup();
    const made = await workspace.createTaskWorktree("t1", repo);
    writeFileSync(join(target, "mine.txt"), "work\n");
    const dir = join(target, ".worktrees", "held");
    mkdirSync(dir, { recursive: true });
    await put(dir);
    expect(await workspace.retireTaskWorktree(made)).toMatchObject({ outcome: "kept" });
    await expect(workspace.removeTaskWorktree(made)).rejects.toThrow(CopyStays);
    expect(existsSync(dir)).toBe(true);
    expect(readFileSync(join(target, "mine.txt"), "utf8")).toBe("work\n");
    expect(await git(repo, ["branch", "--list", made.branch])).toContain(made.branch);
  });

  it("a copy an older version closed: its return is harmless", async () => {
    const { workspace, repo, target, listed, places } = await setup();
    const made = await workspace.createTaskWorktree("t1", repo);
    // An older version knows no chosen folder and removes the copy with git alone.
    await git(repo, ["worktree", "remove", "--force", target]);
    await git(repo, ["branch", "-D", made.branch]);
    expect(await places.markedCopies()).toEqual([]);
    await workspace.removeTaskWorktree(made);
    expect(await listed()).toEqual([]);
    expect((await workspace.createTaskWorktree("t1", repo)).cwd).toBe(target);
  });
});
