import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ChangePresentationDraft } from "@shared/changePresentation";
import { RISK_DIMENSIONS } from "@shared/risk";
import type { WorkingCopyBase } from "@shared/workIdentity";
import { describe, expect, it, vi } from "vitest";
import { hasLfs, logoAtOrigin, withGitLfs } from "../../../tests/helpers/gitLfs";
import {
  adoptHere,
  api,
  commit,
  computerAccount,
  gitProject,
  MODEL,
  model,
  PROVIDER,
  placedWorldHooks,
  said,
  world,
} from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CONTRACT_CHANGES, ComputerBehindError } from "../connection/contractChanges";
import { WorkingCopies } from "../helper/workingCopies";
import { appPathsFor } from "../paths";
import { seedTask } from "../tasks/seedTask";
import { git } from "../workspace/git";
import { SEEDED_REF } from "../workspace/workspaceRefs";
import { seedProject } from "./placedSeed";

/**
 * A task on a computer that runs work, in a project that has an origin and
 * whose finished work merges on the home (`tests/helpers/placedWorld.ts`;
 * docs/helper/landing-branch-on-other-computers.md): the home's branch holds merges its
 * origin never got, so that computer gets them from the home, when the task
 * starts and when its change conflicts with a later one.
 */

// Integration budget (docs/test-cohorts.md, "Budgets"): real git on the
// computer and here, as `placedLocalProject.test.ts`, whose budget this is.
vi.setConfig({ testTimeout: 25_000 });

// This file is about the landing branch crossing, not the clamp below the UI
// (utilityQos.test.ts holds it), so its git runs at this run's own priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

placedWorldHooks({ now: () => Date.now(), reset: () => {} });

const STORY: ChangePresentationDraft = {
  title: "docs: name the website",
  why: ["The page had no name."],
  whatChanged: ["The page names the website."],
  before: ["There was no name."],
  after: ["The name is there."],
  noPicture: "A text file has no screen.",
  checked: [{ check: "Read the page", result: "It names the website." }],
  verification: [],
  risk: Object.fromEntries(
    RISK_DIMENSIONS.map((dimension) => [dimension, { level: "low", why: "One line of text." }]),
  ) as ChangePresentationDraft["risk"],
  unfinished: [],
};

/** What the newest turn handed the model, without the turns before it. */
function heardLast(): string {
  const heard = api.requests.at(-1)?.body.messages ?? [];
  return JSON.stringify(heard.filter(({ role }) => role === "user").at(-1) ?? "");
}

/** Merges a logo its origin gets whole, then art whose content stays on the home; answers that merge. */
async function artOnlyAtHome(home: string): Promise<string> {
  await logoAtOrigin(home, commit);
  writeFileSync(join(home, "art.psd"), "the picture itself\n");
  return commit(home, "feat: art");
}

/** A computer whose container app is ready, where each task's commands run in a container. */
function containedCopies(project: Awaited<ReturnType<typeof gitProject>>) {
  const copies = new WorkingCopies(scratchDir("infinitary-placed-contained-"), {
    pool: false,
    runtimeFact: async (runtime) => ({ runtime, state: "ready" }),
  });
  const origin = join(project.home, "..", "origin.git");
  const paths = appPathsFor(scratchDir("infinitary-placed-contained-home-"));
  return {
    /** Sends the home's branch there, as a start and a conflict do. */
    seed: (task: string) =>
      seedProject(
        {
          deviceName: () => "Mac mini",
          projectName: () => "home",
          homeRepo: async () => project.home,
          paths,
        },
        "mac-mini",
        task,
        "repo",
        (order) => copies.seed(order),
        { origin },
      ),
    prepare: (task: string, seed?: string, base?: WorkingCopyBase) =>
      copies.prepare(
        task,
        base ? undefined : { origin },
        seed,
        base,
        undefined,
        undefined,
        undefined,
        "podman",
      ),
  };
}

/**
 * A home whose project has an origin, with one merge on its main that the
 * origin never got. With `address` the project's origin is that one, which
 * git reads as the folder here through the settings `withGitLfs` made.
 */
async function homeAheadOfOrigin(options?: Parameters<typeof world>[1], address?: string) {
  const project = await gitProject();
  if (address) {
    const settings = process.env.GIT_CONFIG_GLOBAL ?? "";
    appendFileSync(settings, `[url "file://${project.origin}"]\n\tinsteadOf = ${address}\n`);
    await git(project.home, ["remote", "set-url", "origin", address]);
  }
  const at = await world(() => project.forge(Buffer.alloc(0)), options);
  const home = at.home();
  const { repo } = await adoptHere(home.repos, project.home);
  home.repos.configure(repo.id, { delivery: "local-only" });
  writeFileSync(join(project.home, "design.md"), "first design\n");
  const merged = await commit(project.home, "docs: a first design");
  const start = async (taskId: string) => {
    model([{ text: "Started." }]);
    await at.start(taskId, "Work on the website.", repo.id);
    await expect.poll(() => home.tasks.get(taskId)?.activity).toBe("idle");
    return at.folders(taskId).work;
  };
  /** The crewmate there prepares its story; answers what its tool told it. */
  const prepareStory = async (taskId: string) => {
    model([
      { tools: [{ name: "prepare_change", args: { story: STORY } }] },
      { text: `Read the answer ${api.requests.length}.` },
    ]);
    const done = `Read the answer ${api.requests.length}.`;
    await home.supervisor.steer.steerCrewmate(taskId, "Prepare the story.");
    await expect.poll(() => home.tasks.get(taskId)?.outcome).toBe(done);
    return said(api.requests.at(-1));
  };
  return { project, at, home, repo, merged, start, prepareStory };
}

describe("a task on another computer whose work merges on the home", () => {
  it("starts from the home's main, ahead of its origin", async () => {
    const { project, home, merged, start } = await homeAheadOfOrigin();

    const work = await start("t-first");

    expect(await git(work, ["rev-parse", "HEAD"])).toBe(merged);
    expect(readFileSync(join(work, "design.md"), "utf8")).toBe("first design\n");
    expect(await git(work, ["rev-parse", "main"])).toBe(merged);
    expect(home.tasks.timeline("t-first").map((event) => event.text)).toContain(
      "a new working copy was made on Mac mini, starting from the latest main",
    );
    expect(home.events).toContainEqual(expect.objectContaining({ text: "Mac mini cloned home." }));

    // Its origin moves past the home's main, and a start follows whichever is ahead.
    await git(project.home, ["push", "--quiet", "origin", "main"]);
    const seed = join(project.home, "..", "seed");
    await git(seed, ["pull", "--quiet", "origin", "main"]);
    writeFileSync(join(seed, "about.md"), "about\n");
    const pushed = await commit(seed, "docs: about");
    await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);
    expect(await git(await start("t-second"), ["rev-parse", "HEAD"])).toBe(pushed);
  });

  it("is sent the version its change conflicts with, resolves it there and prepares its story", async () => {
    const { project, home, start, prepareStory } = await homeAheadOfOrigin();
    const work = await start("t-name");
    writeFileSync(join(work, "design.md"), "first design\nnamed by the crewmate\n");
    const before = await commit(work, "docs: name the website");

    writeFileSync(join(project.home, "design.md"), "first design\nnamed on the home\n");
    const target = await commit(project.home, "docs: another name");
    const refused = await prepareStory("t-name");

    expect(refused).toContain("Local merge conflict with main in");
    expect(refused).toContain("design.md");
    expect(refused).toContain(target);
    expect(home.tasks.delivery.changePresentation("t-name")).toBeUndefined();
    expect(await git(work, ["rev-parse", "HEAD"])).toBe(before);
    expect(await git(work, ["rev-parse", "main"])).toBe(target);

    // The crewmate there meets the same conflict, which it could not see before.
    const identity = ["-c", "user.name=Crewmate", "-c", "user.email=crew@localhost"];
    await expect(git(work, [...identity, "rebase", target])).rejects.toThrow();
    expect(await git(work, ["diff", "--name-only", "--diff-filter=U"])).toBe("design.md");
    writeFileSync(join(work, "design.md"), "first design\nboth names\n");
    await git(work, ["add", "design.md"]);
    await git(work, [...identity, "-c", "core.editor=true", "rebase", "--continue"]);

    expect(await prepareStory("t-name")).toContain("Prepared presentation 1");
    expect(home.tasks.delivery.changePresentation("t-name")?.revisions[0]).toMatchObject({
      base: target,
      head: await git(work, ["rev-parse", "HEAD"]),
    });
  });

  it("is sent the version a merge here met a conflict with before its crewmate is asked to repair it", async () => {
    const { project, home, start } = await homeAheadOfOrigin();
    const work = await start("t-click");
    writeFileSync(join(work, "design.md"), "first design\nnamed by the crewmate\n");
    await commit(work, "docs: name the website");
    writeFileSync(join(project.home, "design.md"), "first design\nnamed on the home\n");
    const target = await commit(project.home, "docs: another name");

    const told = new Promise<string>((resolve) =>
      model((request) => {
        resolve(said(request));
        return { text: "Repairing." };
      }),
    );
    const settled = await home.supervisor.settling.settle.settleTaskDetailed(
      "t-click",
      "land",
      undefined,
      undefined,
      "captain",
    );

    expect(settled.ok).toBe(false);
    expect(settled.text).toContain("The app handed this repair to the author.");
    expect(await told).toContain(`where main stands at ${target}`);
    expect(await git(work, ["rev-parse", "main"])).toBe(target);
  });

  it("tells the crewmate there when the version could not be sent", async () => {
    const { project, at, home, start, prepareStory } = await homeAheadOfOrigin();
    const work = await start("t-behind");
    writeFileSync(join(work, "design.md"), "first design\nnamed by the crewmate\n");
    await commit(work, "docs: name the website");
    writeFileSync(join(project.home, "design.md"), "first design\nnamed on the home\n");
    await commit(project.home, "docs: another name");
    await at.restartComputer({
      changes: CONTRACT_CHANGES.names.filter((change) => change !== "landing-branch-seed"),
    });
    await expect
      .poll(() => home.devices.version(at.deviceId)?.changes?.includes("landing-branch-seed"))
      .toBe(false);
    await at.inReach("t-behind");

    const refused = await prepareStory("t-behind");

    expect(refused).toContain("Local merge conflict with main in");
    expect(refused).toContain("could not be sent: Mac mini must be updated before");
  });

  it("prepares the story of a change that merges cleanly, naming no conflict", async () => {
    const { project, home, merged, start, prepareStory } = await homeAheadOfOrigin();
    const work = await start("t-clean");
    writeFileSync(join(work, "design.md"), "first design\nnamed by the crewmate\n");
    await commit(work, "docs: name the website");
    writeFileSync(join(project.home, "about.md"), "about\n");
    await commit(project.home, "docs: about");

    const answer = await prepareStory("t-clean");

    expect(answer).toContain("Prepared presentation 1");
    expect(answer).not.toContain("conflict");
    expect(home.tasks.delivery.changePresentation("t-clean")?.revisions[0]?.base).toBe(merged);
  });

  it("starts at the version a merge left on the home while it was being sent", async () => {
    const { project, at, start } = await homeAheadOfOrigin();
    let later = "";
    at.beforeOrder("inf:working-copy:seed", async () => {
      writeFileSync(join(project.home, "about.md"), "about\n");
      later = await commit(project.home, "docs: about");
    });

    const work = await start("t-moving");

    expect(later).not.toBe("");
    expect(await git(work, ["rev-parse", "HEAD"])).toBe(later);
  });

  it("starts at the origin's branch when it and the home's each moved on, as a task at the home does", async () => {
    const { project, start } = await homeAheadOfOrigin();
    const elsewhere = join(project.home, "..", "seed");
    writeFileSync(join(elsewhere, "about.md"), "about\n");
    const pushed = await commit(elsewhere, "docs: about");
    await git(elsewhere, ["push", "--quiet", "origin", "HEAD:main"]);

    expect(await git(await start("t-apart"), ["rev-parse", "HEAD"])).toBe(pushed);
  });

  it.runIf(hasLfs)(
    "starts without a Git LFS file only the home has, and tells the crewmate which",
    async () => {
      withGitLfs();
      const { project, home, start } = await homeAheadOfOrigin();
      const merged = await artOnlyAtHome(project.home);

      const work = await start("t-lfs");

      expect(await git(work, ["rev-parse", "HEAD"])).toBe(merged);
      expect(await git(work, ["status", "--porcelain"])).toBe("");
      expect(readFileSync(join(work, "logo.psd"), "utf8")).toBe("the logo itself\n");
      expect(readFileSync(join(work, "art.psd"), "utf8")).toContain("git-lfs.github.com/spec/");
      expect(said(api.requests.at(-1))).toContain(
        "origin did not give the content of these Git LFS files: art.psd.",
      );
      expect(home.events).toContainEqual(
        expect.objectContaining({
          text: "Mac mini started work from the newest version of home. Its origin does not have the content of these Git LFS files: art.psd",
        }),
      );

      // A later version of that file stops git there, unless it runs as the crewmate is told.
      writeFileSync(join(project.home, "art.psd"), "a later picture\n");
      const later = await commit(project.home, "feat: later art");
      expect(await home.placed.sendLandingBranch("t-lfs")).toBe(later);
      await expect(git(work, ["rebase", later])).rejects.toThrow();
      const goOn = { env: { GIT_LFS_SKIP_DOWNLOAD_ERRORS: "1" } };
      await git(work, ["rebase", "--abort"], goOn);
      await git(work, ["rebase", later], goOn);
      expect(await git(work, ["rev-parse", "HEAD"])).toBe(later);
    },
  );

  it("starts a task whose commands run in a container from the home's main, in a clone of its own", async () => {
    const { project, merged } = await homeAheadOfOrigin();

    const there = containedCopies(project);
    const { dir, lfsPointers } = await there.prepare(
      "t-contained",
      await there.seed("t-contained"),
    );

    expect(lstatSync(join(dir, ".git")).isDirectory()).toBe(true);
    expect(await git(dir, ["rev-parse", "HEAD"])).toBe(merged);
    expect(readFileSync(join(dir, "design.md"), "utf8")).toBe("first design\n");
    expect(lfsPointers).toBeUndefined();
  });

  it.runIf(hasLfs)(
    "starts one in a container, and its review, without a Git LFS file only the home has",
    async () => {
      withGitLfs();
      const { project } = await homeAheadOfOrigin();
      const merged = await artOnlyAtHome(project.home);
      const there = containedCopies(project);

      const started = await there.prepare("t-contained", await there.seed("t-contained"));
      const at = { task: "t-contained", headSha: merged };
      const review = await there.prepare("t-review", undefined, at);

      for (const { dir, lfsPointers } of [started, review]) {
        expect(await git(dir, ["rev-parse", "HEAD"])).toBe(merged);
        expect(readFileSync(join(dir, "logo.psd"), "utf8")).toBe("the logo itself\n");
        expect(lfsPointers).toEqual({ count: 1, files: ["art.psd"] });
      }

      writeFileSync(join(project.home, "art.psd"), "a later picture\n");
      const later = await commit(project.home, "feat: later art");
      expect(await there.seed("t-contained")).toBe(later);
      const next = { task: "t-contained", headSha: later, previousHead: merged };
      const moved = await there.prepare("t-review", undefined, next);

      expect(moved.dir).toBe(review.dir);
      expect(await git(moved.dir, ["rev-parse", "HEAD"])).toBe(later);
      expect(await git(moved.dir, ["status", "--porcelain"])).toBe("");
    },
  );

  it.runIf(hasLfs)(
    "moves a review in a container, made before the home first sent its branch, past a Git LFS file only the home has",
    async () => {
      withGitLfs();
      const { project } = await homeAheadOfOrigin();
      const there = containedCopies(project);
      await there.prepare("t-contained");
      const first = { task: "t-contained", headSha: project.main };
      const review = await there.prepare("t-review", undefined, first);
      expect(await git(review.dir, ["for-each-ref", SEEDED_REF])).toBe("");

      const merged = await artOnlyAtHome(project.home);
      expect(await there.seed("t-contained")).toBe(merged);
      const next = { task: "t-contained", headSha: merged, previousHead: project.main };
      const moved = await there.prepare("t-review", undefined, next);

      expect(moved.dir).toBe(review.dir);
      expect(await git(moved.dir, ["rev-parse", "HEAD"])).toBe(merged);
      expect(await git(moved.dir, ["status", "--porcelain"])).toBe("");
      expect(moved.lfsPointers).toEqual({ count: 1, files: ["art.psd"] });
    },
  );

  it.runIf(hasLfs)(
    "starts a review of a change that holds a Git LFS file only the home has, and moves it to a newer version",
    async () => {
      withGitLfs();
      const { project, at, home, repo, start } = await homeAheadOfOrigin();
      const merged = await artOnlyAtHome(project.home);
      const built = await start("t-lfs");
      seedTask(home.tasks, {
        id: "t-review",
        title: "review",
        prompt: `Review the change at ${merged}.`,
        intent: { goal: "The change is reviewed.", userWords: "Review the change." },
        status: "queued",
        deviceId: at.deviceId,
        repoId: repo.id,
        parentId: "t-lfs",
        shape: { kind: "review", kind_source: "host:review" },
      });
      home.tasks.delivery.recordChangeEvidence("t-review", { headSha: merged });

      model([{ text: "Read." }]);
      await home.supervisor.starts.dispatchQueuedTask("t-review");
      await expect.poll(() => home.tasks.get("t-review")?.activity).toBe("idle");

      const { work } = at.folders("t-review");
      expect(await git(work, ["rev-parse", "HEAD"])).toBe(merged);
      expect(readFileSync(join(work, "logo.psd"), "utf8")).toBe("the logo itself\n");
      expect(readFileSync(join(work, "art.psd"), "utf8")).toContain("git-lfs.github.com/spec/");
      expect(said(api.requests.at(-1))).toContain(
        "origin did not give the content of these Git LFS files: art.psd.",
      );

      // The first newer version is assigned whole, the next as what changed since.
      for (const picture of ["a later picture", "the last picture"]) {
        writeFileSync(join(project.home, "art.psd"), `${picture}\n`);
        const later = await commit(project.home, `feat: ${picture}`);
        await home.placed.sendLandingBranch("t-lfs");
        await git(built, ["rebase", later], { env: { GIT_LFS_SKIP_DOWNLOAD_ERRORS: "1" } });
        model([{ text: `Read ${picture}.` }]);
        await home.supervisor.steer.steerCrewmate("t-review", "Review the newer version.");
        await expect.poll(() => home.tasks.get("t-review")?.outcome).toBe(`Read ${picture}.`);

        expect(await git(work, ["rev-parse", "HEAD"])).toBe(later);
        expect(heardLast()).toContain(
          "origin did not give the content of these Git LFS files: art.psd.",
        );
      }
    },
  );

  // A move clones only from where projects live, not from a folder.
  it.runIf(hasLfs)(
    "takes a task that moves there with a Git LFS file only the home has",
    async () => {
      withGitLfs();
      const { project, at, home, repo } = await homeAheadOfOrigin(
        {
          forges: () => ({
            hosts: [{ host: "github.com", name: "GitHub" }],
            signIns: [{ host: "github.com", name: "GitHub", login: "crew", state: "ok", since: 1 }],
          }),
          runsHere: true,
          leftovers: true,
          signedInTo: [computerAccount("acct_placed_there", PROVIDER)],
          served: [{ accountId: "acct_placed_there", models: [{ provider: PROVIDER, id: MODEL }] }],
        },
        "https://github.com/examples/website.git",
      );
      const merged = await artOnlyAtHome(project.home);
      model([{ text: "Started." }]);
      await at.start("t-moves", "Work on the website.", repo.id, "here");
      await expect.poll(() => home.tasks.get("t-moves")?.activity).toBe("idle");

      model([{ text: "Went on there." }]);
      await home.supervisor.moves.requestComputerMove("t-moves", at.deviceId, "captain");
      await expect.poll(() => home.tasks.get("t-moves")?.outcome).toBe("Went on there.");
      expect(home.tasks.get("t-moves")?.deviceId).toBe(at.deviceId);

      const { work } = at.folders("t-moves");
      expect(await git(work, ["rev-parse", "HEAD"])).toBe(merged);
      expect(await git(work, ["status", "--porcelain"])).toBe("");
      expect(readFileSync(join(work, "art.psd"), "utf8")).toContain("git-lfs.github.com/spec/");
      expect(heardLast()).toContain(
        "origin did not give the content of these Git LFS files: art.psd.",
      );
    },
  );

  it("starts a task that opens a pull request from its origin, sending none of the home's unpushed work", async () => {
    const { project, at, home, repo, start } = await homeAheadOfOrigin();
    await start("t-local");
    home.repos.configure(repo.id, { delivery: "direct-pr" });
    at.ordered.length = 0;

    const work = await start("t-pull");

    expect(await git(work, ["rev-parse", "HEAD"])).toBe(project.main);
    expect(existsSync(join(work, "design.md"))).toBe(false);
    expect(at.ordered).not.toContain("inf:working-copy:seed");
  });

  it("measures its story from the home's working branch, not the origin's older one", async () => {
    const { project, home, repo, merged, start, prepareStory } = await homeAheadOfOrigin({
      workingBranch: () => "staging",
    });
    home.repos.configure(repo.id, { workingBranch: "staging" });
    await git(project.home, ["push", "--quiet", "origin", `${project.main}:refs/heads/staging`]);
    await git(project.home, ["fetch", "--quiet", "origin"]);

    // Before the home has the branch, its origin's is the newest there is.
    expect(await git(await start("t-early"), ["rev-parse", "HEAD"])).toBe(project.main);

    await git(project.home, ["branch", "--no-track", "staging", merged]);
    const work = await start("t-staged");
    expect(await git(work, ["rev-parse", "HEAD"])).toBe(merged);
    writeFileSync(join(work, "name.md"), "the name\n");
    await commit(work, "docs: name the website");

    expect(await prepareStory("t-staged")).toContain("Prepared presentation 1");
    expect(home.tasks.delivery.changePresentation("t-staged")?.revisions[0]?.base).toBe(merged);
  });

  it("does not start from the origin's older version when the home's cannot be read", async () => {
    const { project, at, home, repo, start } = await homeAheadOfOrigin();
    at.ordered.length = 0;
    const refusal = () =>
      home.placed.prepare(at.deviceId, "t-unread", repo.id).then(
        () => "started",
        (caught: Error) => caught.message,
      );

    await git(project.home, ["checkout", "--quiet", "--detach"]);
    await git(project.home, ["branch", "-D", "main"]);
    expect(await refusal()).toBe("home has no branch to start from on this computer.");

    expect(at.ordered.filter((channel) => channel.startsWith("inf:working-copy:"))).toEqual([]);
    expect(at.holds()).toEqual({ tasks: [], workingCopies: [] });

    // A folder that is gone holds no version at all, so the origin's is the newest.
    renameSync(project.home, `${project.home}-moved`);
    expect(await git(await start("t-gone"), ["rev-parse", "HEAD"])).toBe(project.main);
  });

  it("waits for a computer from before the home's main could cross to update, making nothing there", async () => {
    const { at, home, repo } = await homeAheadOfOrigin({
      changes: CONTRACT_CHANGES.names.filter((change) => change !== "landing-branch-seed"),
    });

    const refused = await home.placed.prepare(at.deviceId, "t-old", repo.id).catch((e) => e);

    expect(refused).toBeInstanceOf(ComputerBehindError);
    expect(refused.message).toBe(
      "Mac mini must be updated before it can start from home's newest version, which is on this computer and not at its origin.",
    );
    expect(at.ordered.filter((channel) => channel.startsWith("inf:working-copy:"))).toEqual([]);
    expect(at.holds()).toEqual({ tasks: [], workingCopies: [] });
  });
});
