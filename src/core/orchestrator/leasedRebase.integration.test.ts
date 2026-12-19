import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startGitHttpHost } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { openGitRoute } from "../forge/gitEndpoint/openGitRoute";
import { GitLabForge } from "../forge/providers/gitlab/gitlabForge";
import { leasedRebase, RebaseRefused, RebaseUncertain, RebaseWithheld } from "./leasedRebase";

vi.setConfig({ testTimeout: 15_000 });

// Intent: the captain's choice, "Automatically rebase task branches only if they still match
// the approved version": a behind branch is rebased and updated only at the checked head, and
// nothing is written when the branch moved, is not behind or does not rebase cleanly.
const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "T",
      GIT_AUTHOR_EMAIL: "t@example.test",
      GIT_COMMITTER_NAME: "T",
      GIT_COMMITTER_EMAIL: "t@example.test",
    },
  }).trim();

function project(repository = "remote.git") {
  const root = scratchDir("infinitary-leased-rebase-");
  const remote = join(root, repository);
  const work = join(root, "work");
  mkdirSync(remote, { recursive: true });
  run(remote, "init", "--bare", "--initial-branch=main", "-q");
  run(root, "clone", "-q", remote, work);
  const commit = (file: string, text: string) => {
    writeFileSync(join(work, file), text);
    run(work, "add", file);
    run(work, "commit", "-q", "-m", `add ${file}`);
  };
  commit("a.txt", "a\n");
  run(work, "push", "-q", "origin", "HEAD:main");
  run(work, "checkout", "-q", "-b", "inf/work");
  commit("work.txt", "work\n");
  run(work, "push", "-q", "origin", "inf/work");
  const head = run(work, "rev-parse", "HEAD");
  run(work, "checkout", "-q", "main");
  return {
    root,
    work,
    remote,
    head,
    commit,
    advanceMain: (text = "m\n") => {
      commit("m.txt", text);
      run(work, "push", "-q", "origin", "main");
    },
  };
}

// Intent: the captain chose to verify the approved repository through the app-owned Git route.
async function routedProject() {
  const host = "gitlab.example.test";
  const owner = "acme";
  const name = "meter";
  const repository = `${owner}/${name}.git`;
  const origin = `https://${host}/${repository}`;
  const p = project(repository);
  p.advanceMain();
  const user = "oauth2";
  const token = "fixture-sign-in";
  const basic = `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
  const upstream = await startGitHttpHost((authorization) => authorization === basic);
  upstream.setRoot(p.root);
  const route = await openGitRoute({
    dir: join(p.root, "endpoint"),
    helper: join(__dirname, "../../../resources/git-credential-infinitary"),
    packaged: true,
    signIns: {
      gitSignIn: async () => ({ user, token }),
      routedGitHosts: () => [host],
      noteGit: () => {},
      rejected: () => {},
    },
    resetHosts: () => [host],
    upstream: () => ({ origin: upstream.origin }),
  }).catch(async (error: unknown) => {
    await upstream.close();
    throw error;
  });
  const forge = new GitLabForge(
    { kind: "gitlab", host, owner, name, dir: p.work },
    { apiBaseUrl: `${upstream.origin}/api/v4`, token: async () => token },
  );
  run(p.work, "remote", "set-url", "origin", origin);
  return {
    ...p,
    origin,
    upstream,
    ask: () =>
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (address) => forge.holdsRemote(address, { host, owner, name, origin }),
      }),
    close: async () => {
      route.close();
      await upstream.close();
    },
  };
}

describe("a signed-in GitLab project's leased rebase", () => {
  it("updates the approved branch through the app endpoint", async () => {
    const p = await routedProject();
    try {
      const main = run(p.remote, "rev-parse", "main");
      const { headSha } = await p.ask();
      expect(run(p.remote, "rev-parse", "inf/work")).toBe(headSha);
      expect(run(p.remote, "rev-parse", "inf/work^")).toBe(main);
      expect(
        p.upstream.seen.filter(
          ({ method, url }) => method === "POST" && url === "/acme/meter.git/git-receive-pack",
        ),
      ).toHaveLength(1);
    } finally {
      await p.close();
    }
  });

  it.each(["another project", "a different local endpoint", "direct HTTPS"] as const)(
    "refuses a push address for %s before reading or writing",
    async (destination) => {
      const p = await routedProject();
      try {
        const push = {
          "another project": p.origin.replace("/meter.git", "/other.git"),
          "a different local endpoint": `${p.upstream.origin}/forge/${new URL(p.origin).host}/acme/meter.git`,
          "direct HTTPS": p.origin.replace("/acme/", ":443/acme/"),
        }[destination];
        run(p.work, "remote", "set-url", "--push", "origin", push);
        await expect(p.ask()).rejects.toThrow("origin is not the project's own repository");
        expect(p.upstream.seen).toHaveLength(0);
        expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
      } finally {
        await p.close();
      }
    },
  );
});

describe("a behind branch's leased rebase", () => {
  it("updates the branch at the checked head onto the target and leaves the folder's branches alone", async () => {
    const p = project();
    p.advanceMain();
    const before = run(p.work, "rev-parse", "main");
    const { headSha } = await leasedRebase({
      repoDir: p.work,
      branch: "inf/work",
      base: "main",
      expectedHead: p.head,
      holdsRemote: (a) => a === p.remote,
    });
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(headSha);
    expect(headSha).not.toBe(p.head);
    expect(run(p.remote, "merge-base", "--is-ancestor", "main", "inf/work") ?? "").toBe("");
    expect(run(p.work, "rev-parse", "main")).toBe(before);
    expect(run(p.work, "for-each-ref", "refs/infinitary")).toBe("");
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("writes nothing when the branch moved since the checked head", async () => {
    const p = project();
    p.advanceMain();
    run(p.work, "checkout", "-q", "inf/work");
    p.commit("late.txt", "late\n");
    run(p.work, "push", "-q", "origin", "inf/work");
    const moved = run(p.remote, "rev-parse", "inf/work");
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
      }),
    ).rejects.toThrow(RebaseRefused);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(moved);
  });

  it("writes nothing when the branch is not behind", async () => {
    const p = project();
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
      }),
    ).rejects.toThrow("not behind");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it("writes nothing and leaves no rebase half-done when the branch does not rebase cleanly", async () => {
    const p = project();
    p.advanceMain("conflict\n");
    run(p.work, "checkout", "-q", "inf/work");
    // The same file in both, so the rebase stops.
    p.commit("m.txt", "other\n");
    run(p.work, "push", "-q", "origin", "inf/work");
    const head = run(p.work, "rev-parse", "HEAD");
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: head,
        holdsRemote: (a) => a === p.remote,
      }),
    ).rejects.toThrow("does not rebase");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(head);
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("writes nothing when the approval's last look refuses right before the push", async () => {
    const p = project();
    p.advanceMain();
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
        beforeWrite: () => "the approval was withdrawn",
      }),
    ).rejects.toThrow(RebaseWithheld);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it("never touches the project folder: no refs, no worktree, no hooks", async () => {
    const p = project();
    p.advanceMain();
    const refs = run(p.work, "for-each-ref");
    const hook = join(p.work, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await leasedRebase({
      repoDir: p.work,
      branch: "inf/work",
      base: "main",
      expectedHead: p.head,
      holdsRemote: (a) => a === p.remote,
    });
    expect(run(p.work, "for-each-ref")).toBe(refs);
    expect(run(p.work, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("answers a push the remote refuses as uncertain, never as nothing written", async () => {
    const p = project();
    p.advanceMain();
    const hook = join(p.remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
      }),
    ).rejects.toThrow(RebaseUncertain);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it("holds the lease on the checked head: a branch that moves after the fetch is never overwritten", async () => {
    const p = project();
    p.advanceMain();
    let moved = "";
    await expect(
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
        beforeWrite: () => {
          run(p.work, "checkout", "-q", "inf/work");
          p.commit("late.txt", "late\n");
          run(p.work, "push", "-q", "origin", "inf/work");
          moved = run(p.remote, "rev-parse", "inf/work");
          return undefined;
        },
      }),
    ).rejects.toThrow(RebaseUncertain);
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(moved);
  });

  it("reads and writes only the project's own repository: another fetch or push address refuses before anything is read", async () => {
    const p = project();
    p.advanceMain();
    const other = join(scratchDir("infinitary-leased-other-"), "other.git");
    mkdirSync(other);
    run(other, "init", "--bare", "-q");
    const ask = () =>
      leasedRebase({
        repoDir: p.work,
        branch: "inf/work",
        base: "main",
        expectedHead: p.head,
        holdsRemote: (a) => a === p.remote,
      });
    run(p.work, "remote", "set-url", "--push", "origin", other);
    await expect(ask()).rejects.toThrow(RebaseRefused);
    run(p.work, "remote", "set-url", "--push", "origin", p.remote);
    run(p.work, "config", `url.${other}.insteadOf`, p.remote);
    await expect(ask()).rejects.toThrow(RebaseRefused);
    expect(run(other, "for-each-ref")).toBe("");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });

  it.each([
    ["by default", false],
    ["with the person's own address-specific policy allowing redirects", true],
  ])(
    "never follows a redirect from the proven address to another one, %s",
    async (_, inherited) => {
      const p = project();
      p.advanceMain();
      let elsewhere = 0;
      const other = createServer((_req, res) => {
        elsewhere += 1;
        res.statusCode = 404;
        res.end();
      });
      await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
      const away = (other.address() as { port: number }).port;
      const proven = createServer((req, res) => {
        res.statusCode = 301;
        res.setHeader("location", `http://127.0.0.1:${away}${req.url}`);
        res.end();
      });
      await new Promise<void>((resolve) => proven.listen(0, "127.0.0.1", resolve));
      const host = `127.0.0.1:${(proven.address() as { port: number }).port}`;
      const bare = `http://${host}/acme/meter.git`;
      const url = bare;
      run(p.work, "remote", "set-url", "origin", url);
      const saved = { count: process.env.GIT_CONFIG_COUNT };
      if (inherited) {
        // Git reads an address-specific entry before the general key the app passes.
        process.env.GIT_CONFIG_COUNT = "1";
        process.env.GIT_CONFIG_KEY_0 = `http.${bare}.followRedirects`;
        process.env.GIT_CONFIG_VALUE_0 = "true";
      }
      try {
        await expect(
          leasedRebase({
            repoDir: p.work,
            branch: "inf/work",
            base: "main",
            expectedHead: p.head,
            holdsRemote: (a) => a === url,
          }),
        ).rejects.toThrow(RebaseRefused);
        expect(elsewhere).toBe(0);
      } finally {
        if (saved.count === undefined) delete process.env.GIT_CONFIG_COUNT;
        else process.env.GIT_CONFIG_COUNT = saved.count;
        delete process.env.GIT_CONFIG_KEY_0;
        delete process.env.GIT_CONFIG_VALUE_0;
        proven.close();
        other.close();
      }
    },
  );

  it.each([
    ["fetch", "set-url"],
    ["push", "set-url --push"],
  ])(
    "refuses an address with a sign-in in it for the %s before any Git call with it",
    async (_, command) => {
      const p = project();
      p.advanceMain();
      const url = "https://token:sekrit@gitlab.example/acme/meter.git";
      run(p.work, "remote", ...command.split(" "), "origin", url);
      let checked = 0;
      const ask = () =>
        leasedRebase({
          repoDir: p.work,
          branch: "inf/work",
          base: "main",
          expectedHead: p.head,
          holdsRemote: () => {
            checked += 1;
            return true;
          },
        });
      await expect(ask()).rejects.toThrow(RebaseRefused);
      await expect(ask()).rejects.not.toThrow(/sekrit/);
      expect(checked).toBe(0);
      expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
    },
  );

  it("reads a failed push back without following a redirect: an unverified address never confirms it", async () => {
    const p = project();
    p.advanceMain();
    let elsewhere = 0;
    const other = createServer((_req, res) => {
      elsewhere += 1;
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const away = (other.address() as { port: number }).port;
    let redirect = false;
    // Serves the project's reads over smart http; pushes are refused and,
    // once `redirect` is set, every read is sent to the other server.
    const proven = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (redirect) {
        res.statusCode = 301;
        res.setHeader("location", `http://127.0.0.1:${away}${req.url}`);
        res.end();
        return;
      }
      if (
        url.searchParams.get("service") === "git-receive-pack" ||
        /receive-pack/.test(url.pathname)
      ) {
        res.statusCode = 403;
        res.end();
        return;
      }
      const v2 = req.headers["git-protocol"] === "version=2";
      const child = spawn(
        "git",
        [
          "upload-pack",
          "--stateless-rpc",
          ...(req.method === "GET" ? ["--advertise-refs"] : []),
          p.remote,
        ],
        { env: { ...process.env, GIT_PROTOCOL: String(req.headers["git-protocol"] ?? "") } },
      );
      res.setHeader(
        "content-type",
        `application/x-git-upload-pack-${req.method === "GET" ? "advertisement" : "result"}`,
      );
      if (req.method === "GET" && !v2) res.write("001e# service=git-upload-pack\n0000");
      child.stdout.pipe(res);
      req.pipe(child.stdin);
    });
    await new Promise<void>((resolve) => proven.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(proven.address() as { port: number }).port}/acme/meter.git`;
    run(p.work, "remote", "set-url", "origin", url);
    try {
      await expect(
        leasedRebase({
          repoDir: p.work,
          branch: "inf/work",
          base: "main",
          expectedHead: p.head,
          holdsRemote: (a) => a === url,
          beforeWrite: () => {
            redirect = true;
            return undefined;
          },
        }),
      ).rejects.toThrow(RebaseUncertain);
      expect(elsewhere).toBe(0);
    } finally {
      proven.close();
      other.close();
    }
  });

  it("sends nothing when more than one push destination resolves for the scratch remote", async () => {
    const p = project();
    p.advanceMain();
    const other = join(scratchDir("infinitary-leased-other-"), "other.git");
    mkdirSync(other);
    run(other, "init", "--bare", "-q");
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "remote.pinned.pushurl";
    process.env.GIT_CONFIG_VALUE_0 = other;
    try {
      await expect(
        leasedRebase({
          repoDir: p.work,
          branch: "inf/work",
          base: "main",
          expectedHead: p.head,
          holdsRemote: (a) => a === p.remote,
        }),
      ).rejects.toThrow(RebaseRefused);
    } finally {
      delete process.env.GIT_CONFIG_COUNT;
      delete process.env.GIT_CONFIG_KEY_0;
      delete process.env.GIT_CONFIG_VALUE_0;
    }
    expect(run(other, "for-each-ref")).toBe("");
    expect(run(p.remote, "rev-parse", "inf/work")).toBe(p.head);
  });
});
