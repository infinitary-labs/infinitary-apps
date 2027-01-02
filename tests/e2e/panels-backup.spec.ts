import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { cleanGitEnv, type GitHttpHost, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { GITHUB_STUB_KEY, type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { seedPersonalWorkspace } from "./personalFixtures";

/**
 * Backing up the panels (docs/personal-panels.md, "Backing up your panels"):
 * attach a repository through the backup's own channel, see the install branch
 * arrive in it, then restore the panels on a computer that has none. The
 * repository is a bare folder served by a local `git http-backend` behind the
 * app's git endpoint (`INFINITARY_GIT_UPSTREAM_URL`), under a github.com
 * address and a made-up GitHub sign-in, so a backup takes the route a real one
 * does: the repository list and lookup, the public question, push rights and
 * the endpoint's one-operation key. The backup is driven through its requests
 * on `window.infinitary.backup`; Settings and the cards come in a later part.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: cleanGitEnv() }).trim();

const mountedIds = (app: LaunchedApp) =>
  app.page.evaluate(() =>
    window.infinitary.plugins.personal.list().then((s) => s.extensions.map((e) => e.id)),
  );

const attach = (app: LaunchedApp, value: string) =>
  app.page.evaluate(
    (name) => window.infinitary.backup.attach({ how: "repository", value: name }),
    value,
  );

let host: GitHttpHost | undefined;
let github: GitHubStub | undefined;

test.afterEach(async () => {
  await host?.close();
  await github?.close();
  host = undefined;
  github = undefined;
});

/** GitHub's repositories `octo/panels`, bare, and the public `octo/open`, behind the endpoint's stand-in upstream. */
async function startGitHubWithRepositories() {
  const root = scratchDir("infinitary-e2e-backup-host-");
  const bare = (name: string) => {
    const dir = join(root, "octo", `${name}.git`);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "--bare", "--initial-branch=main", ".");
    return dir;
  };
  const repositories = { panels: bare("panels") };
  host = await startGitHttpHost((authorization) => {
    const decoded = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    return decoded.endsWith(`:${GITHUB_STUB_KEY}`);
  });
  host.setRoot(root);
  github = await startGitHubStub();
  github.setProjects([
    { fullName: "octo/panels", private: true },
    { fullName: "octo/open", private: false },
  ]);
  const env = { ...github.env, INFINITARY_GIT_UPSTREAM_URL: host.origin };
  return { repositories, env };
}

test("backs up the panels, then restores them where there are none", async () => {
  test.setTimeout(180_000);
  const { repositories, env } = await startGitHubWithRepositories();
  const remote = repositories.panels;

  const source = scratchDir("infinitary-e2e-backup-source-");
  const workspace = seedPersonalWorkspace(
    source,
    join(process.cwd(), "tests", "fixtures", "personal"),
  );
  seedGitHubSignIn(source);
  const first = await launchApp({ userDataDir: source, withMockProvider: true, env });
  try {
    await expect.poll(() => mountedIds(first), { timeout: 30_000 }).toContain("open-items");
    // The seeded panel is a file the app has not committed yet; a backup carries commits.
    git(workspace, "add", "--", "open-items");
    git(
      workspace,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.net",
      "commit",
      "-m",
      "seed open-items",
      "--",
      "open-items",
    );
    expect(git(remote, "for-each-ref", "refs/heads/installs")).toBe("");

    // The list holds the repositories the sign-in can push to, with their privacy.
    expect(await first.page.evaluate(() => window.infinitary.backup.repositories())).toMatchObject({
      ok: true,
      repositories: [
        { fullName: "octo/panels", private: true },
        { fullName: "octo/open", private: false },
      ],
    });
    // A public repository asks first, and nothing reaches it before that is answered.
    expect(await attach(first, "octo/open")).toMatchObject({ ok: false, asks: "public" });
    expect(host?.seen.filter((each) => each.url.startsWith("/octo/open.git"))).toEqual([]);
    expect(await first.page.evaluate(() => window.infinitary.backup.view())).toMatchObject({
      repository: null,
    });
    expect(await attach(first, "octo/panels")).toMatchObject({ ok: true });
    await expect
      .poll(() => first.page.evaluate(() => window.infinitary.backup.view()), { timeout: 60_000 })
      .toMatchObject({
        failure: null,
        lastBackup: { branch: expect.stringMatching(/^installs\//) },
      });
  } finally {
    await first.close();
  }
  const branch = git(remote, "for-each-ref", "--format=%(refname)", "refs/heads/installs");
  expect(branch).toMatch(/^refs\/heads\/installs\/[^/]+\/(live|dev)-[0-9a-f]{4}$/);
  // The push went through the app's endpoint, which signed it with the app's GitHub sign-in.
  expect(host?.seen.some((each) => each.url.startsWith("/octo/panels.git/git-receive-pack"))).toBe(
    true,
  );
  // The app's own files stay out of what is backed up.
  const files = git(remote, "ls-tree", "-r", "--name-only", branch).split("\n");
  expect(files).toContain("open-items/panel.tsx");
  expect(files.filter((file) => file === "AGENTS.md" || file.startsWith(".claude/skills"))).toEqual(
    [],
  );

  const wiped = scratchDir("infinitary-e2e-backup-wiped-");
  seedGitHubSignIn(wiped);
  const second = await launchApp({ userDataDir: wiped, withMockProvider: true, env });
  try {
    expect(await mountedIds(second)).toEqual([]);
    // Restore reads only the attached repository or one the sign-in can write to.
    expect(await attach(second, "octo/panels")).toMatchObject({ ok: true });
    const listed = await second.page.evaluate(() => window.infinitary.backup.installs());
    const saved = listed.installs.filter((each) => each.panels.includes("open-items"));
    expect(saved).toHaveLength(1);
    const branch = saved[0]?.branch ?? "";
    // A restored panel is served what it asks for at once, so the request asks first.
    const asked = await second.page.evaluate(
      (which) => window.infinitary.backup.restore({ branch: which, panels: ["open-items"] }),
      branch,
    );
    expect(asked).toMatchObject({ ok: false, asks: "grants" });
    const restored = await second.page.evaluate(
      ([which, commit]) =>
        window.infinitary.backup.restore({
          branch: which,
          panels: ["open-items"],
          confirmed: commit,
        }),
      [branch, asked.token ?? ""] as const,
    );
    expect(restored).toMatchObject({ ok: true });
    await expect.poll(() => mountedIds(second), { timeout: 30_000 }).toContain("open-items");
  } finally {
    await second.close();
  }
});
