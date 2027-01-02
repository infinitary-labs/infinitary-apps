import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backupAnswerSchema } from "@shared/backup";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ShareGitHub, ShareGitHubError } from "../listings/shareGitHub";
import { seedPersonalWorkspace } from "../personal/workspace";
import { APP_GIT_IDENTITY, git } from "../workspace/git";
import { GitTookTooLong } from "../workspace/gitProcess";
import { machineSegment, nameSlug } from "./branch";
import { classifyFailure } from "./failure";
import { pushCommit } from "./push";
import { BackupRecordFile } from "./record";
import { PanelsBackup } from "./service";

// These tests chain real git and are not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const HARDWARE = "5C1A2B3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D";

/** A workspace seeded the way the app seeds it, with the design skill from this checkout. */
async function workspace() {
  const root = scratchDir("infinitary-backup-");
  const dir = join(root, "personal");
  await seedPersonalWorkspace({ dir, skillsSourceDir: process.cwd() });
  const remote = join(root, "remote.git");
  await git(root, ["init", "--bare", "-q", remote]);
  return { root, dir, remote };
}

async function commitPanel(dir: string, id: string, text: string) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "panel.tsx"), text);
  await git(dir, ["add", "-A", "--", id]);
  await git(dir, [...APP_GIT_IDENTITY, "commit", "-q", "-m", `change ${id}`, "--only", "--", id]);
}

/** The workspace's write queue as PersonalExtensions runs it: one git write at a time. */
function queue() {
  let chain: Promise<unknown> = Promise.resolve();
  return <T>(write: () => Promise<T>): Promise<T> => {
    const run = chain.then(write, write);
    chain = run.catch(() => {});
    return run;
  };
}

async function backupOf(
  dir: string,
  root: string,
  overrides: Partial<ConstructorParameters<typeof PanelsBackup>[0]> = {},
) {
  return new PanelsBackup({
    workspaceDir: dir,
    record: await BackupRecordFile.open(join(root, "panels-backup.json")),
    kind: "live",
    computerName: () => "Sam's MacBook Pro",
    hardwareId: async () => HARDWARE,
    write: queue(),
    github: () => undefined,
    now: () => 1_798_000_000_000,
    delayMs: 20,
    ...overrides,
  });
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => Promise<boolean> | boolean, limitMs = 15_000) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await check()) return;
    await settle(25);
  }
  throw new Error("the awaited state never came");
}

describe("branch names", () => {
  it("slugs a computer's name and tags it with 4 hex of a salted hash", () => {
    expect(nameSlug("Sam's MacBook Pro")).toBe("sam-s-macbook-pro");
    const a = machineSegment({ computerName: "Mac", hardwareId: HARDWARE, repositoryId: "101" });
    expect(a).toMatch(/^mac-[0-9a-f]{4}$/);
    // The hash finds the computer again after a rename, and differs per repository.
    expect(
      machineSegment({ computerName: "Renamed", hardwareId: HARDWARE, repositoryId: "101" }),
    ).toMatch(new RegExp(`^renamed-${a.slice(4)}$`));
    expect(
      machineSegment({ computerName: "Mac", hardwareId: HARDWARE, repositoryId: "102" }),
    ).not.toBe(a);
  });
});

// Its slowest cases, the stops of a push held by a 6 s hook, take about 7 s; docs/test-cohorts/panels-backup.md records five times that, 35 s.
vi.setConfig({ testTimeout: 35_000 });

describe("PanelsBackup", () => {
  it("pushes nothing and changes nothing in the workspace before a repository is attached", async () => {
    const { root, dir, remote } = await workspace();
    const read = vi.fn(async () => HARDWARE);
    const backup = await backupOf(dir, root, { hardwareId: read });
    const tracked = await git(dir, ["ls-files"]);
    const exclude = readFileSync(join(dir, ".git", "info", "exclude"), "utf8");
    await commitPanel(dir, "clock", "export default null;");
    backup.noteWrite();
    await settle(200);
    expect(await git(remote, ["for-each-ref"])).toBe("");
    expect(read).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, ".git", "info", "exclude"), "utf8")).toBe(exclude);
    const now = (await git(dir, ["ls-files"])).split("\n").sort();
    expect(now).toEqual([...tracked.split("\n"), "clock/panel.tsx"].sort());
    expect(backup.view()).toMatchObject({ repository: null, working: false, failure: null });
    backup.dispose();
  });

  it("attaches by untracking the app's files in one commit, then pushes main to this install's branch", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const before = await git(dir, ["ls-files", "--", ".claude/skills/infinitary-design"]);
    expect(before.split("\n").length).toBeGreaterThan(50);
    const backup = await backupOf(dir, root);
    const answer = await backup.attach({ how: "repository", value: remote });
    expect(answer.ok).toBe(true);
    await until(() => backup.view().lastBackup !== null);
    const branch = backup.view().lastBackup?.branch ?? "";
    expect(branch).toMatch(/^installs\/sam-s-macbook-pro-[0-9a-f]{4}\/live-[0-9a-f]{4}$/);
    const tree = await git(remote, ["ls-tree", "-r", "--name-only", `refs/heads/${branch}`]);
    expect(tree.split("\n")).toEqual(["clock/panel.tsx"]);
    expect(await git(dir, ["log", "-1", "--format=%s"])).toBe("stop tracking the app's own files");
    // Pushing by address wrote no remote and no tracking ref in the workspace.
    expect(await git(dir, ["remote"])).toBe("");
    expect(await git(dir, ["for-each-ref", "refs/remotes"])).toBe("");
    // The files stay on disk, only untracked.
    expect(await git(dir, ["ls-files", "--", "AGENTS.md"])).toBe("");
    expect(await git(dir, ["status", "--porcelain"])).toBe("");
    backup.dispose();
  });

  it("commits a heal after untracking: the app's files stay out, new panels go in", async () => {
    const { root, dir, remote } = await workspace();
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    // The app rewrites a managed file at the next start, as a new version would.
    writeFileSync(join(dir, "AGENTS.md"), "scribbled over");
    const logged: string[] = [];
    const healed = await seedPersonalWorkspace({
      dir,
      skillsSourceDir: process.cwd(),
      excludeManaged: true,
      log: (line) => logged.push(line),
    });
    expect(healed.healed).toEqual(["AGENTS.md"]);
    // The old heal staged the ignored file by name, which git refuses, and only logged it.
    expect(logged.filter((line) => line.includes("could not commit managed files"))).toEqual([]);
    expect(await git(dir, ["ls-files", "--", "AGENTS.md"])).toBe("");
    expect(await git(dir, ["status", "--porcelain"])).toBe("");
    await commitPanel(dir, "notes", "export default null;");
    expect(await git(dir, ["ls-tree", "--name-only", "HEAD"])).toBe("notes");
    backup.dispose();
  });

  it("lets a commit finish while a push is stalled, and runs one push at a time", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    // A remote that takes a while to accept, the way a slow network does.
    const hook = join(remote, "hooks", "pre-receive");
    const pushes = join(root, "pushes.log");
    writeFileSync(hook, `#!/bin/sh\necho start >> "${pushes}"\nsleep 1\necho end >> "${pushes}"\n`);
    chmodSync(hook, 0o755);
    const write = queue();
    const seen = () =>
      existsSync(pushes) ? readFileSync(pushes, "utf8").split("\n").filter(Boolean) : [];
    const backup = await backupOf(dir, root, { write });
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().working);
    await until(() => seen().length >= 1);
    // A commit through the workspace's own queue, while the push waits on the remote.
    await write(() => commitPanel(dir, "notes", "export default null;"));
    expect(seen()).toEqual(["start"]);
    expect(backup.view().working).toBe(true);
    // Its write is heard while the push runs, so a second push follows the first.
    backup.noteWrite();
    await until(() => seen().length >= 4, 20_000);
    await until(() => !backup.view().working, 20_000);
    expect(seen()).toEqual(["start", "end", "start", "end"]);
    expect(backup.view().failure).toBeNull();
    backup.dispose();
  });

  it("stops on a refusal, says why, and never forces", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const branch = `refs/heads/${backup.view().lastBackup?.branch}`;
    const pushed = await git(remote, ["rev-parse", branch]);
    // Someone rewrote that branch on the remote: this install's next push would not fast-forward.
    const other = join(root, "other");
    await git(root, ["init", "-q", "-b", "main", other]);
    writeFileSync(join(other, "x"), "x");
    await git(other, ["add", "x"]);
    await git(other, [...APP_GIT_IDENTITY, "commit", "-q", "-m", "elsewhere"]);
    await git(other, ["push", "-q", "--force", remote, `HEAD:${branch}`]);
    const elsewhere = await git(remote, ["rev-parse", branch]);
    expect(elsewhere).not.toBe(pushed);
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    await until(() => backup.view().failure !== null);
    expect(backup.view().failure).toBe(
      "This install's branch changed somewhere else, so the backup stopped instead of overwriting it.",
    );
    expect(await git(remote, ["rev-parse", branch])).toBe(elsewhere);
    // A stopped backup schedules nothing more until the captain asks again.
    await commitPanel(dir, "later", "export default null;");
    backup.noteWrite();
    await settle(200);
    expect(await git(remote, ["rev-parse", branch])).toBe(elsewhere);
    backup.dispose();
  });

  it("starts its own branch when the workspace was made anew", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const first = backup.view().lastBackup?.branch;
    // A wipe: the workspace is seeded again with new history; the record stays.
    rmSync(dir, { recursive: true, force: true });
    await seedPersonalWorkspace({ dir, skillsSourceDir: process.cwd(), excludeManaged: true });
    await commitPanel(dir, "again", "export default null;");
    backup.noteWrite();
    await until(() => backup.view().lastBackup?.branch !== first);
    expect(backup.view().failure).toBeNull();
    backup.dispose();
  });
});

describe("changing or stopping the attach", () => {
  it("stops sending, forgets the repository, and ends a push that was running without reviving the attach", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 1\n");
    chmodSync(hook, 0o755);
    const path = join(root, "panels-backup.json");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().working);
    expect(backup.stop()).toMatchObject({ ok: true });
    await until(() => !backup.view().working);
    await settle(100);
    expect(backup.view()).toMatchObject({ repository: null, lastBackup: null, failure: null });
    expect(existsSync(path)).toBe(false);
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    await settle(200);
    expect(backup.view().working).toBe(false);
    expect(backup.stop()).toMatchObject({ ok: false });
    backup.dispose();
  });

  it("re-attaches to another repository keeping the install id, on a branch of its own", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const second = join(root, "second.git");
    await git(root, ["init", "--bare", "-q", second]);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const first = backup.view().lastBackup?.branch ?? "";
    await backup.attach({ how: "repository", value: second });
    await until(async () => (await git(second, ["for-each-ref", "--format=%(refname)"])) !== "");
    const install = (branch: string) => branch.split("/").at(-1);
    expect(install(await git(second, ["for-each-ref", "--format=%(refname)"]))).toBe(
      install(first),
    );
    backup.dispose();
  });
});

describe("the branch an install writes to", () => {
  it("keeps its branch when the computer is renamed, and when one hardware read fails", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    let name = "Sam's MacBook Pro";
    let hardware: string | null = HARDWARE;
    const backup = await backupOf(dir, root, {
      computerName: () => name,
      hardwareId: async () => hardware,
    });
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const first = backup.view().lastBackup?.branch;
    name = "Renamed";
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    const pushed = async () => {
      const head = await git(dir, ["rev-parse", "main"]);
      await until(
        async () =>
          (await git(remote, ["for-each-ref", "--format=%(objectname)"]))
            .split("\n")
            .includes(head) && !backup.view().working,
      );
    };
    await pushed();
    expect(backup.view().lastBackup?.branch).toBe(first);
    hardware = null;
    await commitPanel(dir, "later", "export default null;");
    backup.noteWrite();
    await pushed();
    expect(backup.view().lastBackup?.branch).toBe(first);
    expect(await git(remote, ["for-each-ref", "--format=%(refname)", "refs/heads/installs"])).toBe(
      `refs/heads/${first}`,
    );
    backup.dispose();
  });

  it("keeps the branch an attach made without a hardware read when a later read succeeds", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    let hardware: string | null = null;
    const backup = await backupOf(dir, root, { hardwareId: async () => hardware });
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const first = backup.view().lastBackup?.branch;
    hardware = HARDWARE;
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    const head = await git(dir, ["rev-parse", "main"]);
    await until(
      async () =>
        (await git(remote, ["for-each-ref", "--format=%(objectname)"]))
          .split("\n")
          .includes(head) && !backup.view().working,
    );
    expect(await git(remote, ["for-each-ref", "--format=%(refname)", "refs/heads/installs"])).toBe(
      `refs/heads/${first}`,
    );
    backup.dispose();
  });

  it("pushes nothing when the hardware read fails before any branch was kept", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    let reads = 0;
    const backup = await backupOf(dir, root, {
      hardwareId: async () => (++reads === 1 ? HARDWARE : null),
    });
    await backup.attach({ how: "repository", value: remote });
    await settle(400);
    expect(await git(remote, ["for-each-ref"])).toBe("");
    expect(backup.view().working).toBe(false);
    backup.dispose();
  });

  it("pushes a commit that landed while a push was running", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 1\n");
    chmodSync(hook, 0o755);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().working);
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    const head = await git(dir, ["rev-parse", "HEAD"]);
    await until(
      async () => (await git(remote, ["for-each-ref", "--format=%(objectname)"])) === head,
    );
    expect(backup.view().failure).toBeNull();
    backup.dispose();
  });
});

describe("which repository may be attached", () => {
  /** GitHub answering that the repository is public, as a stand-in for the sign-in's reading. */
  const publicRepository = {
    repository: async (name: string) => ({ id: 7, fullName: name, private: false }),
  } as unknown as ShareGitHub;

  it.each([
    "acme/panels",
    "git@github.com:acme/panels.git",
    "ssh://git@github.com/acme/panels",
    "http://github.com/acme/panels",
  ])(
    "asks before attaching a public repository given as %s, and changes nothing meanwhile",
    async (value) => {
      const { root, dir } = await workspace();
      const backup = await backupOf(dir, root, { github: () => publicRepository });
      const asked = await backup.attach({ how: "repository", value });
      expect(asked).toMatchObject({ ok: false, asks: "public" });
      expect(backup.view().repository).toBeNull();
      expect(await git(dir, ["ls-files", "--", "AGENTS.md"])).not.toBe("");
      backup.dispose();
    },
  );

  it("refuses an address that carries a password, and keeps it off the record", async () => {
    const { root, dir } = await workspace();
    const backup = await backupOf(dir, root);
    for (const value of [
      "https://sam:ghp_x7Kq92@git.example.com/sam/panels.git",
      "https://sam:ghp_x7Kq92@github.com/sam/panels",
      "https://ghp_x7Kq92@github.com/sam/panels",
      "https://ghp_x7Kq92@git.example.com/sam/panels.git",
    ]) {
      const answer = await backup.attach({ how: "repository", value });
      expect(answer.ok).toBe(false);
      expect(answer.text).toContain("carries a password");
      expect(answer.text).not.toContain("ghp_x7Kq92");
    }
    expect(backup.view().repository).toBeNull();
    backup.dispose();
  });
});

describe("what a stopped backup says", () => {
  it("says a rejected push in a sentence of its own, without git's line", () => {
    const failure = Object.assign(new Error("Command failed: git push /tmp/x"), {
      cmd: "git push /tmp/x",
      stderr: " ! [rejected]        abc -> refs/heads/installs/m/live-1 (non-fast-forward)",
    });
    const said = classifyFailure(failure).text;
    expect(said).toBe(
      "This install's branch changed somewhere else, so the backup stopped instead of overwriting it.",
    );
  });

  // A spent allowance passes by itself.
  it("keeps going after GitHub's rate limit, told by its headers, but stops for a 403 that refuses the push", async () => {
    const answer = (rateLimit: { remaining: number; resetAt: string | null } | null) =>
      new ShareGitHub({
        call: async () => ({
          status: 403,
          requestId: null,
          rateLimit,
          retryAfterSeconds: null,
          link: null,
          body: JSON.stringify({ message: "Forbidden" }),
        }),
      });
    // GitHub's primary limit names no words, only that no calls are left.
    const limited = await answer({ remaining: 0, resetAt: "2027-01-02T12:00:00Z" })
      .repository("acme/panels")
      .catch((caught: unknown) => caught);
    expect(classifyFailure(limited)).toEqual({ text: m.backupFailed(), stops: false });
    const refused = await answer({ remaining: 4000, resetAt: null })
      .repository("acme/panels")
      .catch((caught: unknown) => caught);
    expect(classifyFailure(refused)).toEqual({ text: m.backupNoRights(), stops: true });
  });

  it("keeps retrying after GitHub rejects the sign-in on the read before a push, and lifts once it answers", async () => {
    const { root, dir } = await workspace();
    let reads = 0;
    const github = {
      repository: async (name: string) => {
        reads += 1;
        if (reads === 2)
          throw new ShareGitHubError(
            "GitHub answered 401 to GET /repos/acme/panels",
            401,
            "sign-in",
          );
        return { fullName: name, id: 7, private: true };
      },
    } as unknown as ShareGitHub;
    const backup = await backupOf(dir, root, { github: () => github });
    await backup.attach({ how: "repository", value: "acme/panels" });
    await until(() => backup.view().failure === m.backupSignInFirst());
    expect(backup.view().repository).not.toBeNull();
    await until(() => reads >= 3);
    await until(() => backup.view().failure !== m.backupSignInFirst());
    await close(backup);
  });

  it("waits for a sign-in after GitHub rejects it, and stops only for a refusal", () => {
    const rejected = new ShareGitHubError(
      "GitHub answered 401 to GET /repos/acme/panels",
      401,
      "sign-in",
    );
    expect(classifyFailure(rejected)).toEqual({ text: m.backupSignInFirst(), stops: false });
    const refused = new ShareGitHubError(
      "GitHub answered 403 to GET /repos/acme/panels",
      403,
      "permission",
    );
    expect(classifyFailure(refused)).toEqual({ text: m.backupNoRights(), stops: true });
  });

  it("ends a push that passes its limit as a time-out, which tries again", async () => {
    const { dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 6\n");
    chmodSync(hook, 0o755);
    const commit = await git(dir, ["rev-parse", "HEAD"]);
    const failure = await pushCommit(
      dir,
      remote,
      commit,
      "refs/heads/installs/studio-mac/live-1a2b",
      undefined,
      300,
    ).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(GitTookTooLong);
    expect(classifyFailure(failure)).toEqual({ text: m.backupTimedOut(), stops: false });
  });

  it("reads only what git printed, so a commit id holding 403 on a lost connection still tries again", () => {
    const lost = Object.assign(
      new Error("Command failed: git push origin 9f403ab:refs/heads/x\nfatal"),
      {
        cmd: "git push origin 9f403ab:refs/heads/x",
        stderr:
          "fatal: unable to access 'https://github.com/acme/panels.git/': Could not resolve host",
      },
    );
    expect(classifyFailure(lost)).toEqual({ text: m.backupFailed(), stops: false });
    // The app's git endpoint listens on a random local port, and a name or port can hold 403.
    const onPort = Object.assign(new Error("Command failed: git push"), {
      cmd: "git push",
      stderr:
        "fatal: unable to access 'http://127.0.0.1:54031/forge/github.com/octo-org/panels403/': Failed to connect",
    });
    expect(classifyFailure(onPort)).toEqual({ text: m.backupFailed(), stops: false });
    const refusedByStatus = Object.assign(new Error("Command failed: git push"), {
      cmd: "git push",
      stderr:
        "fatal: unable to access 'https://github.com/acme/panels.git/': The requested URL returned error: 403",
    });
    expect(classifyFailure(refusedByStatus)).toEqual({ text: m.backupNoRights(), stops: true });
    const refused = Object.assign(new Error("Command failed: git push origin 9f1ab:refs/heads/x"), {
      cmd: "git push origin 9f1ab:refs/heads/x",
      stderr: "remote: Permission to acme/panels.git denied to someone.",
    });
    expect(classifyFailure(refused)).toEqual({ text: m.backupNoRights(), stops: true });
  });

  it("says a time-out of the app's own limit as a time-out", () => {
    expect(classifyFailure(new GitTookTooLong())).toEqual({
      text: m.backupTimedOut(),
      stops: false,
    });
  });

  it("answers a request that failed with words that say to try again, never that the backup will", async () => {
    const { root, dir } = await workspace();
    const github = {
      repository: async () => {
        throw new ShareGitHubError("GitHub answered 503 to GET /repos/acme/panels", 503);
      },
    } as unknown as ShareGitHub;
    const backup = await backupOf(dir, root, { github: () => github });
    const answer = await backup.attach({ how: "repository", value: "acme/panels" });
    expect(answer).toEqual({ ok: false, text: m.backupRequestFailed() });
    expect(answer.text).not.toMatch(/later/i);
    await close(backup);
  });
});

describe("restore", () => {
  it("lists installs with their panels and copies the picked panels in one commit", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default 'clock';");
    await commitPanel(dir, "notes", "export default 'notes';");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    backup.dispose();

    // A new computer: a fresh workspace that attaches the same repository.
    const fresh = await workspace();
    const other = await backupOf(fresh.dir, fresh.root);
    await other.attach({ how: "repository", value: remote });
    await until(() => other.view().lastBackup !== null);
    const listed = await other.installs(remote);
    const saved = listed.installs.filter((each) => each.panels.includes("clock"));
    expect(saved).toHaveLength(1);
    expect(saved[0]?.panels).toEqual(["clock", "notes"]);
    const branch = saved[0]?.branch ?? "";
    const asked = await other.restore({ repository: remote, branch, panels: ["clock"] });
    const commit = asked.token ?? "";
    const before = await git(fresh.dir, ["rev-list", "--count", "HEAD"]);
    const answer = await other.restore({
      repository: remote,
      branch,
      panels: ["clock"],
      confirmed: commit,
    });
    expect(answer).toEqual({ ok: true, text: "Restored clock." });
    expect(await git(fresh.dir, ["rev-list", "--count", "HEAD"])).toBe(String(Number(before) + 1));
    expect(await git(fresh.dir, ["show", "HEAD:clock/panel.tsx"])).toBe("export default 'clock';");
    expect(await git(fresh.dir, ["ls-files", "--", "notes"])).toBe("");
    // A restore adds and never overwrites what the workspace already has.
    writeFileSync(join(fresh.dir, "clock", "panel.tsx"), "mine");
    const again = await other.restore({
      repository: remote,
      branch,
      panels: ["clock"],
      confirmed: commit,
    });
    expect(again.ok).toBe(false);
    other.dispose();
  });

  it("lists only the other installs that have panels, and a reseeded workspace's old branch", async () => {
    const { root, dir, remote } = await workspace();
    // Another computer's install that backed up nothing but the seed, and one that holds a panel.
    for (const panel of [null, "notes"]) {
      const other = await workspace();
      if (panel) await commitPanel(other.dir, panel, "export default 'notes';");
      const away = await backupOf(other.dir, other.root);
      await away.attach({ how: "repository", value: remote });
      await until(() => away.view().lastBackup !== null);
      away.dispose();
    }
    await commitPanel(dir, "clock", "export default 'clock';");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const own = backup.view().lastBackup?.branch;
    const listed = (await backup.installs(remote)).installs;
    // Its own branch holds only what is already here, and the empty install has nothing to copy.
    expect(listed.map((each) => each.panels)).toEqual([["notes"]]);
    expect(listed.map((each) => each.branch)).not.toContain(own);
    backup.dispose();

    // A workspace made anew after a wipe keeps the record but shares no history with that branch,
    // so the branch holds the panels it lost and is offered.
    const file = join(root, "panels-backup.json");
    const kept = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...kept, base: "0".repeat(40) }));
    const reseeded = await backupOf(dir, root);
    const after = (await reseeded.installs(remote)).installs;
    expect(after.map((each) => each.branch)).toContain(own);
    reseeded.dispose();
  });

  it("refuses a repository that is neither attached nor one the sign-in can push to", async () => {
    const { root, dir, remote } = await workspace();
    const readOnly = {
      repository: async (name: string) => ({
        id: 9,
        fullName: name,
        private: true,
        canPush: false,
      }),
    } as unknown as ShareGitHub;
    const backup = await backupOf(dir, root, { github: () => readOnly });
    const own = m.backupRestoreOwnOnly();
    expect(await backup.installs(remote)).toMatchObject({ ok: false, text: own });
    expect(await backup.installs("octo-org/theirs")).toMatchObject({ ok: false, text: own });
    expect(
      await backup.restore({
        repository: "octo-org/theirs",
        branch: "installs/a/live-1",
        panels: ["x"],
      }),
    ).toEqual({ ok: false, text: own });
    backup.dispose();
  });

  it("refuses an address that runs a command", async () => {
    const { root, dir } = await workspace();
    const backup = await backupOf(dir, root);
    const answer = await backup.attach({ how: "repository", value: "ext::sh -c touch% /tmp/x" });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/owner\/name, or an address/);
    backup.dispose();
  });
});

/** Disposes and waits out a push still in flight, whose result would write the record into a folder the test has removed. */
async function close(backup: PanelsBackup) {
  backup.dispose();
  await until(() => !backup.view().working);
}

/** A repository nobody answers for: a web address whose port refuses at once, the way a lost connection does. */
const UNREACHABLE = "http://127.0.0.1:1/panels.git";

describe("a lost connection", () => {
  // Only a refusal stops the backup; a lost connection is tried again without a press.
  it("keeps the reason in view and tries again without a press", async () => {
    const { root, dir } = await workspace();
    const lines: string[] = [];
    const backup = await backupOf(dir, root, { log: (line) => lines.push(line) });
    await backup.attach({ how: "repository", value: UNREACHABLE, allowPublic: true });
    await until(() => lines.filter((line) => line.includes("panels backup failed")).length >= 2);
    expect(backup.view().failure).toBe(m.backupFailed());
    await close(backup);
  });

  it("still stops for a refusal, which another try would not change", async () => {
    const { root, dir } = await workspace();
    const missing = join(root, "nowhere.git");
    const lines: string[] = [];
    const backup = await backupOf(dir, root, { log: (line) => lines.push(line) });
    await backup.attach({ how: "repository", value: missing });
    await until(() => backup.view().failure !== null);
    await settle(300);
    expect(lines.filter((line) => line.includes("panels backup failed"))).toHaveLength(1);
    await close(backup);
  });
});

describe("commits that take only their own paths", () => {
  // A commit of the backup's takes only its own paths, whatever else is staged.
  it("leaves a half-built panel staged and out of the untracking commit", async () => {
    const { root, dir, remote } = await workspace();
    mkdirSync(join(dir, "half"), { recursive: true });
    writeFileSync(join(dir, "half", "panel.tsx"), "export default null; // unfinished");
    await git(dir, ["add", "--", "half"]);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    const committed = await git(dir, ["show", "--name-only", "--format=", "HEAD"]);
    expect(committed).not.toContain("half/");
    expect(committed).toContain("AGENTS.md");
    expect(await git(dir, ["diff", "--cached", "--name-only"])).toBe("half/panel.tsx");
    await close(backup);
  });

  it("leaves a half-built panel staged and out of the restore commit", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default 'clock';");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    await close(backup);
    const fresh = await workspace();
    const other = await backupOf(fresh.dir, fresh.root);
    await other.attach({ how: "repository", value: remote });
    await until(() => other.view().lastBackup !== null);
    const install = (await other.installs(remote)).installs[0];
    const branch = install?.branch ?? "";
    mkdirSync(join(fresh.dir, "half"), { recursive: true });
    writeFileSync(join(fresh.dir, "half", "panel.tsx"), "export default null; // unfinished");
    await git(fresh.dir, ["add", "--", "half"]);
    const answer = await other.restore({
      repository: remote,
      branch,
      panels: ["clock"],
      confirmed:
        (await other.restore({ repository: remote, branch, panels: ["clock"] })).token ?? "",
    });
    expect(answer.ok).toBe(true);
    expect(await git(fresh.dir, ["show", "--name-only", "--format=", "HEAD"])).toBe(
      "clock/panel.tsx",
    );
    expect(await git(fresh.dir, ["diff", "--cached", "--name-only"])).toBe("half/panel.tsx");
    other.dispose();
  });
});

describe("a repository whose privacy the app cannot tell", () => {
  it("asks before attaching an address that is not on GitHub, and not for a folder", async () => {
    const { root, dir, remote } = await workspace();
    const backup = await backupOf(dir, root);
    const asked = await backup.attach({
      how: "repository",
      value: "https://gitlab.example.com/sam/panels.git",
    });
    expect(asked).toMatchObject({ ok: false, asks: "public" });
    expect(asked.text).toContain("cannot tell");
    expect(backup.view().repository).toBeNull();
    expect(await backup.attach({ how: "repository", value: remote })).toMatchObject({ ok: true });
    await close(backup);
  });

  it.each([
    ["became public", { id: 7, private: false }, m.backupPublic({ name: "acme/panels" })],
    [
      "is another repository now",
      { id: 8, private: true },
      m.backupOtherRepository({ name: "acme/panels" }),
    ],
  ])(
    "reads GitHub again before a push and stops, sending nothing, when the repository %s",
    async (_case, later, said) => {
      const { root, dir } = await workspace();
      let reads = 0;
      const github = {
        repository: async (name: string) => ({
          fullName: name,
          ...(++reads === 1 ? { id: 7, private: true } : later),
        }),
      } as unknown as ShareGitHub;
      const backup = await backupOf(dir, root, { github: () => github });
      expect(await backup.attach({ how: "repository", value: "acme/panels" })).toMatchObject({
        ok: true,
      });
      await until(() => backup.view().failure !== null);
      expect(backup.view().failure).toBe(said);
      await close(backup);
    },
  );
});

describe("a backup while the app is signed out of GitHub", () => {
  it("sends nothing and says to sign in, then reads GitHub again once signed in, without a press", async () => {
    const { root, dir } = await workspace();
    let signedIn = true;
    let reads = 0;
    const github = {
      repository: async (name: string) => {
        reads += 1;
        // Signing out right after the attach's own read leaves the first push signed out.
        if (reads === 1) signedIn = false;
        return { fullName: name, id: 7, private: true };
      },
    } as unknown as ShareGitHub;
    const backup = await backupOf(dir, root, { github: () => (signedIn ? github : undefined) });
    expect(await backup.attach({ how: "repository", value: "acme/panels" })).toMatchObject({
      ok: true,
    });
    await until(() => backup.view().failure !== null);
    expect(backup.view().failure).toBe(m.backupSignInFirst());
    expect(backup.view().lastBackup).toBeNull();
    signedIn = true;
    await until(() => reads >= 2);
    await until(() => backup.view().failure !== m.backupSignInFirst());
    await close(backup);
  });
});

describe("restore's question", () => {
  /** A panel with a manifest and a background server, as a backed-up workspace holds one. */
  async function backedUpWith(write: (dir: string) => void) {
    const { root, dir, remote } = await workspace();
    write(dir);
    await git(dir, ["add", "-A"]);
    await git(dir, [...APP_GIT_IDENTITY, "commit", "-q", "-m", "panels", "--only", "--", "."]);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    await close(backup);
    const fresh = await workspace();
    const other = await backupOf(fresh.dir, fresh.root, {
      added: () => ["already-added"],
    });
    await other.attach({ how: "repository", value: remote });
    await until(() => other.view().lastBackup !== null);
    const branch = (await other.installs(remote)).installs[0]?.branch ?? "";
    return { other, fresh, remote, branch };
  }

  // A restored panel is served what it asks for at once, so restore asks first, in the add card's words.
  it("names what each picked panel asks for and whether it runs in the background, and copies nothing until confirmed", async () => {
    const { other, fresh, remote, branch } = await backedUpWith((dir) => {
      mkdirSync(join(dir, "board"), { recursive: true });
      writeFileSync(join(dir, "board", "panel.tsx"), "export default null;");
      writeFileSync(
        join(dir, "board", "manifest.json"),
        JSON.stringify({ reads: ["tasks.board"] }),
      );
      writeFileSync(join(dir, "board", "server.ts"), "export default {};");
      mkdirSync(join(dir, "clock"), { recursive: true });
      writeFileSync(join(dir, "clock", "panel.tsx"), "export default null;");
    });
    const asked = await other.restore({ repository: remote, branch, panels: ["board", "clock"] });
    expect(asked).toMatchObject({ ok: false, asks: "grants" });
    expect(asked.text).toContain(m.backupPanelRuns({ id: "board", asks: "Reads your tasks" }));
    expect(asked.text).toContain(
      m.backupPanelAsks({ id: "clock", asks: "Reads nothing of yours" }),
    );
    expect(await git(fresh.dir, ["ls-files", "--", "board", "clock"])).toBe("");
    const done = await other.restore({
      repository: remote,
      branch,
      panels: ["board", "clock"],
      confirmed: asked.token ?? "",
    });
    expect(done).toEqual({ ok: true, text: "Restored board and clock." });
    other.dispose();
  });

  it("asks again when the branch moved between the question and the yes, and copies nothing", async () => {
    const { other, fresh, remote, branch } = await backedUpWith((dir) => {
      mkdirSync(join(dir, "clock"), { recursive: true });
      writeFileSync(join(dir, "clock", "panel.tsx"), "export default null;");
    });
    const asked = await other.restore({ repository: remote, branch, panels: ["clock"] });
    expect(asked).toMatchObject({ ok: false, asks: "grants" });
    const head = (await other.installs(remote)).installs[0]?.commit ?? "";
    const moved = await git(remote, [
      ...APP_GIT_IDENTITY,
      "commit-tree",
      `${head}^{tree}`,
      "-p",
      head,
      "-m",
      "moved",
    ]);
    await git(remote, ["update-ref", `refs/heads/${branch}`, moved]);
    const again = await other.restore({
      repository: remote,
      branch,
      panels: ["clock"],
      confirmed: asked.token ?? "",
    });
    expect(again).toMatchObject({ ok: false, asks: "grants" });
    expect(again.token).not.toBe(asked.token);
    expect(await git(fresh.dir, ["ls-files", "--", "clock"])).toBe("");
    other.dispose();
  });

  it("asks again when the yes came for fewer panels than are now picked, and copies nothing", async () => {
    const { other, fresh, remote, branch } = await backedUpWith((dir) => {
      for (const id of ["clock", "notes"]) {
        mkdirSync(join(dir, id), { recursive: true });
        writeFileSync(join(dir, id, "panel.tsx"), "export default null;");
      }
    });
    const asked = await other.restore({ repository: remote, branch, panels: ["clock"] });
    const wider = await other.restore({
      repository: remote,
      branch,
      panels: ["clock", "notes"],
      confirmed: asked.token ?? "",
    });
    expect(wider).toMatchObject({ ok: false, asks: "grants" });
    expect(wider.text).toContain("notes");
    expect(await git(fresh.dir, ["ls-files", "--", "clock", "notes"])).toBe("");
    other.dispose();
  });

  it("still answers whole when the most panels a restore may pick are asked about", async () => {
    const ids = Array.from({ length: 100 }, (_, at) => `panel-number-${at}`);
    const { other, remote, branch } = await backedUpWith((dir) => {
      for (const id of ids) {
        mkdirSync(join(dir, id), { recursive: true });
        writeFileSync(join(dir, id, "panel.tsx"), "export default null;");
        writeFileSync(
          join(dir, id, "manifest.json"),
          JSON.stringify({ reads: ["tasks.board"], moves: true }),
        );
      }
    });
    const asked = await other.restore({ repository: remote, branch, panels: ids });
    expect(asked.asks).toBe("grants");
    expect(asked.text.length).toBeGreaterThan(4_000);
    expect(backupAnswerSchema.safeParse(asked).success).toBe(true);
    other.dispose();
  });

  // A panel the workspace already has by another way counts as kept.
  it("counts a panel added from elsewhere as kept, and restores the rest", async () => {
    const { other, fresh, remote, branch } = await backedUpWith((dir) => {
      for (const id of ["already-added", "notes"]) {
        mkdirSync(join(dir, id), { recursive: true });
        writeFileSync(join(dir, id, "panel.tsx"), "export default null;");
      }
    });
    const done = await other.restore({
      repository: remote,
      branch,
      panels: ["already-added", "notes"],
      confirmed:
        (
          await other.restore({
            repository: remote,
            branch,
            panels: ["already-added", "notes"],
          })
        ).token ?? "",
    });
    expect(done).toEqual({ ok: true, text: "Restored notes. already-added stayed as it was." });
    expect(await git(fresh.dir, ["ls-files", "--", "already-added"])).toBe("");
    other.dispose();
  });
});

describe("stop and another attach end a push that is running", () => {
  // A push that is running ends with the backup it belongs to, not ten minutes later.
  async function stalled() {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const hook = join(remote, "hooks", "pre-receive");
    const started = join(root, "hook-started");
    writeFileSync(hook, `#!/bin/sh\ntouch "${started}"\nsleep 6\n`);
    chmodSync(hook, 0o755);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    // The remote has the push in hand, so what ends next is a push that is really running.
    await until(() => existsSync(started));
    return { root, remote, backup };
  }

  it("ends it on stop long before the remote would have answered", async () => {
    const { remote, backup } = await stalled();
    const stoppedAt = Date.now();
    backup.stop();
    await until(() => !backup.view().working, 3_000);
    expect(Date.now() - stoppedAt).toBeLessThan(3_000);
    await settle(7_000);
    expect(await git(remote, ["for-each-ref", "refs/heads/installs"])).toBe("");
    await close(backup);
  });

  it("ends it when another repository is attached, which then gets its push", async () => {
    const { root, remote, backup } = await stalled();
    const second = join(root, "second.git");
    await git(root, ["init", "--bare", "-q", second]);
    await backup.attach({ how: "repository", value: second });
    await until(async () => (await git(second, ["for-each-ref"])) !== "", 4_000);
    expect(await git(second, ["for-each-ref", "--format=%(refname)"])).toMatch(
      /^refs\/heads\/installs\//,
    );
    await settle(7_000);
    expect(await git(remote, ["for-each-ref", "refs/heads/installs"])).toBe("");
    await close(backup);
  });
});

describe("what retry says", () => {
  // Retry says Backed up only for a push that put main in the repository.
  it("says so only when main is in the repository", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    let reads = 0;
    const backup = await backupOf(dir, root, {
      hardwareId: async () => (++reads === 1 ? HARDWARE : null),
    });
    await backup.attach({ how: "repository", value: remote });
    await settle(200);
    // The hardware cannot be read and no branch was kept, so nothing was sent.
    expect(await backup.retry()).toEqual({ ok: false, text: m.backupNotSentYet() });
    await close(backup);
  });

  it("says so for a workspace already in the repository", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    expect(await backup.retry()).toEqual({ ok: true, text: m.backupDone() });
    await close(backup);
  });

  it("does not say so while a push is still running", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 1\n");
    chmodSync(hook, 0o755);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().working);
    expect(await backup.retry()).toEqual({ ok: false, text: m.backupNotSentYet() });
    await close(backup);
  });
});

describe("a token in a web address", () => {
  // A sign-in in an address never reaches the record, the screen or the log.
  it("is refused, and never reaches the log from a record an earlier version saved", async () => {
    const { root, dir } = await workspace();
    const refused = await (await backupOf(dir, root)).attach({
      how: "repository",
      value: "https://ghp_x7Kq92@git.example.com/sam/panels.git",
      allowPublic: true,
    });
    expect(refused.ok).toBe(false);
    expect(refused.text).not.toContain("ghp_x7Kq92");
    const file = join(root, "panels-backup.json");
    const address = "http://ghp_x7Kq92@127.0.0.1:1/panels.git";
    writeFileSync(
      file,
      JSON.stringify({
        repository: { address, id: address, name: address, private: null },
        install: "live-aaaa",
        base: "",
      }),
    );
    await commitPanel(dir, "clock", "export default null;");
    const lines: string[] = [];
    const backup = await backupOf(dir, root, { log: (line) => lines.push(line) });
    backup.noteWrite();
    await until(() => lines.length > 0);
    expect(lines.join("\n")).not.toContain("ghp_x7Kq92");
    await close(backup);
  });
});
