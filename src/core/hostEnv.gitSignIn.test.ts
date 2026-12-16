import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { ForgeSignInStore } from "./forge";
import {
  configureBundledGit,
  configureGitSignIn,
  gitHelperResetParameters,
  hostEnv,
} from "./hostEnv";
import { resolveBundledGit } from "./workspace/bundledGit";

/**
 * Git that never prompts, and answers GitHub only with the app's own
 * sign-in (git integration PR 1.2, `docs/forge.md`), proven with real git
 * against a local HTTPS host that asks for a sign-in the way GitHub does:
 * a 401 with a Basic challenge. The host here is 127.0.0.1 on a random
 * port, standing where github.com stands in the app.
 *
 * - The app's helper answers with `x-access-token` and the stored sign-in.
 * - A credential helper in the person's own git config (the keychain's,
 *   another program's sign-in) is never asked for that host - unless the
 *   repository folder itself names a helper for the host in its local
 *   config, which is that folder's choice and answers there alone
 *   (PERS-9).
 * - A host with no sign-in here gets nothing, and git fails at once rather
 *   than waiting on a prompt nobody sees.
 */

const ASKPASS = join(__dirname, "../../resources/git-askpass");

let tls: { key: string; cert: string };
let server: Server | undefined;

beforeAll(() => {
  const dir = scratchDir("infinitary-git-tls-");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  tls = {
    key: readFileSync(join(dir, "key.pem"), "utf8"),
    cert: readFileSync(join(dir, "cert.pem"), "utf8"),
  };
});

afterEach(async () => {
  configureGitSignIn(undefined);
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function challengingHost(): Promise<{ port: number; auths: string[] }> {
  const auths: string[] = [];
  server = createServer(tls, (req, res) => {
    const auth = req.headers.authorization;
    if (auth) auths.push(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString("utf8"));
    // Every attempt is refused, so git stops after the answer it was given.
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="GitHub"' });
    res.end();
  });
  const listening = server;
  await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", () => resolve()));
  return { port: (listening.address() as AddressInfo).port, auths };
}

function setup(signedIn: boolean, port: number) {
  const home = scratchDir("infinitary-git-home-");
  const store = new ForgeSignInStore(join(home, "forges"));
  if (signedIn) {
    store.write("127.0.0.1", { token: "gho_app_sign_in", scopes: [], login: "o", createdAt: 1 });
  }
  // The person's own git config carries a helper that would answer with
  // another sign-in: the app must never let it speak for its host.
  const globalConfig = join(home, "gitconfig");
  writeFileSync(
    globalConfig,
    '[credential]\n\thelper = "!f() { echo username=someone-else; echo password=not-the-app; }; f"\n',
  );
  configureGitSignIn({
    askpass: ASKPASS,
    signInDir: store.root,
    hosts: [`127.0.0.1:${port}`],
  });
  return { home, globalConfig };
}

function lsRemote(port: number, globalConfig: string, home: string, cwd: string = home) {
  return new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = execFile(
      "git",
      ["ls-remote", `https://127.0.0.1:${port}/o/r.git`],
      {
        cwd,
        env: hostEnv(
          {
            HOME: home,
            GIT_CONFIG_GLOBAL: globalConfig,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_SSL_NO_VERIFY: "1",
          },
          cwd,
        ),
        timeout: 20_000,
      },
      (error, _stdout, stderr) => {
        resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, stderr });
      },
    );
    child.stdin?.end();
  });
}

/**
 * The same two answers from the git on the search path and, where
 * `pnpm install` vendored it (a Mac), from the app's own git, which a
 * crewmate's shell finds first (git integration phase 2).
 */
const appGit = resolveBundledGit(
  { packaged: false, appDir: join(__dirname, "../.."), resourcesDir: "" },
  {},
);
const gits = [
  { name: "the git on the search path", bundled: undefined },
  ...(appGit ? [{ name: "the app's own git", bundled: appGit }] : []),
];

describe.each(gits)("$name under the app", ({ bundled }) => {
  beforeEach(() => configureBundledGit(bundled));
  afterEach(() => configureBundledGit(undefined));

  it("answers the host with the app's own sign-in, never another helper's", async () => {
    const host = await challengingHost();
    const { home, globalConfig } = setup(true, host.port);
    const result = await lsRemote(host.port, globalConfig, home);
    expect(result.code).not.toBe(0);
    expect(host.auths).toContain("x-access-token:gho_app_sign_in");
    expect(host.auths.join("\n")).not.toContain("not-the-app");
  });

  it("answers a host on the person's own server signed in after the helper was named, with that host's own user name", async () => {
    const host = await challengingHost();
    const { home, globalConfig } = setup(false, host.port);
    const store = new ForgeSignInStore(join(home, "forges"));
    // The hosts are read at each spawn: a sign-in made since counts.
    const signedIn: string[] = [];
    configureGitSignIn({ askpass: ASKPASS, signInDir: store.root, hosts: () => signedIn });
    store.write("127.0.0.1", {
      token: "glpat_server_key",
      scopes: [],
      login: "o",
      createdAt: 1,
      kind: "gitlab",
      gitUser: "oauth2",
    });
    signedIn.push(`127.0.0.1:${host.port}`);
    const result = await lsRemote(host.port, globalConfig, home);
    expect(result.code).not.toBe(0);
    expect(host.auths).toContain("oauth2:glpat_server_key");
    expect(host.auths.join("\n")).not.toContain("not-the-app");
  });

  it("answers with the folder's own local helper from a subfolder of it, never the app's sign-in", async () => {
    const host = await challengingHost();
    const { home, globalConfig } = setup(true, host.port);
    // The ERP shape (PERS-9): the folder's own config clears what came
    // before it and names its helper, generously and for this host.
    const repo = scratchDir("infinitary-git-local-repo-");
    execFileSync("git", ["init", "--quiet", repo], {
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: home },
    });
    mkdirSync(join(repo, "src", "deep"), { recursive: true });
    const helper = '"!f() { echo username=local-user; echo password=local-pass; }; f"';
    writeFileSync(
      join(repo, ".git", "config"),
      `[credential]\n\thelper = \n\thelper = ${helper}\n[credential "https://127.0.0.1:${host.port}"]\n\thelper = \n\thelper = ${helper}\n`,
    );
    const result = await lsRemote(host.port, globalConfig, home, join(repo, "src", "deep"));
    expect(result.code).not.toBe(0);
    expect(host.auths).toContain("local-user:local-pass");
    expect(host.auths.join("\n")).not.toContain("gho_app_sign_in");
    expect(host.auths.join("\n")).not.toContain("not-the-app");
  });

  it("gives a host with no sign-in here nothing, and fails without waiting on a prompt", async () => {
    const host = await challengingHost();
    const { home, globalConfig } = setup(false, host.port);
    const result = await lsRemote(host.port, globalConfig, home);
    expect(result.code).not.toBe(0);
    expect(host.auths.join("\n")).not.toContain("not-the-app");
    expect(host.auths.join("\n")).not.toContain("gho_");
  });
});

/**
 * Which hosts a folder's own config spares its reset (PERS-9), read from
 * real config files shaped as git writes them. The values are stand-in
 * helper names: only whether a helper is effectively named is read,
 * never what it would answer.
 */
describe("the folder-local helper a spawn spares its reset", () => {
  const GITHUB_RESET = "'credential.https://github.com.helper='";
  const GITLAB_RESET = "'credential.https://gitlab.com.helper='";

  function repoWith(config: string): string {
    const repo = scratchDir("infinitary-git-reset-repo-");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "config"), config);
    return repo;
  }

  beforeEach(() =>
    configureGitSignIn({
      askpass: ASKPASS,
      signInDir: scratchDir("infinitary-git-reset-signins-"),
      hosts: ["github.com", "gitlab.com"],
    }),
  );

  it("spares only the host the folder names for itself", () => {
    const repo = repoWith('[credential "https://github.com"]\n\thelper = store\n');
    expect(gitHelperResetParameters(repo)).toEqual([GITLAB_RESET]);
    expect(gitHelperResetParameters()).toEqual([GITHUB_RESET, GITLAB_RESET]);
  });

  it("keeps the reset where the folder's last word for the host clears its helper", () => {
    const repo = repoWith('[credential "https://github.com"]\n\thelper = store\n\thelper = \n');
    expect(gitHelperResetParameters(repo)).toEqual([GITHUB_RESET, GITLAB_RESET]);
  });

  it("spares every host where the folder names a generic helper", () => {
    const repo = repoWith("[credential]\n\thelper = store\n");
    expect(gitHelperResetParameters(repo)).toEqual([]);
  });

  it("spares nothing for a helper the folder names for another host", () => {
    const repo = repoWith('[credential "https://gitlab.com"]\n\thelper = store\n');
    expect(gitHelperResetParameters(repo)).toEqual([GITHUB_RESET]);
  });

  it("reads a linked worktree's common config", () => {
    const main = repoWith('[credential "https://github.com"]\n\thelper = store\n');
    const topicGitDir = join(main, ".git", "worktrees", "topic");
    mkdirSync(topicGitDir, { recursive: true });
    writeFileSync(join(topicGitDir, "commondir"), "../..\n");
    const worktree = scratchDir("infinitary-git-reset-worktree-");
    writeFileSync(join(worktree, ".git"), `gitdir: ${topicGitDir}\n`);
    expect(gitHelperResetParameters(worktree)).toEqual([GITLAB_RESET]);
  });

  it("reads a main working tree's config.worktree when the repository enables worktree config", () => {
    const disabled = repoWith("");
    writeFileSync(
      join(disabled, ".git", "config.worktree"),
      '[credential "https://github.com"]\n\thelper = store\n',
    );
    expect(gitHelperResetParameters(disabled)).toEqual([GITHUB_RESET, GITLAB_RESET]);
    const repo = repoWith("[extensions]\n\tworktreeConfig = true\n");
    writeFileSync(
      join(repo, ".git", "config.worktree"),
      '[credential "https://gitlab.com"]\n\thelper = store\n',
    );
    expect(gitHelperResetParameters(repo)).toEqual([GITHUB_RESET]);
  });

  it("keeps the reset when the folder's local config cannot be read", () => {
    const repo = scratchDir("infinitary-git-reset-unreadable-");
    mkdirSync(join(repo, ".git", "config"), { recursive: true });
    expect(() => gitHelperResetParameters(repo)).not.toThrow();
    expect(gitHelperResetParameters(repo)).toEqual([GITHUB_RESET, GITLAB_RESET]);
    expect(() => hostEnv({}, repo)).not.toThrow();
  });

  it("reads the folder's config again once it changes", () => {
    const repo = repoWith('[credential "https://github.com"]\n\thelper = store\n');
    expect(gitHelperResetParameters(repo)).toEqual([GITLAB_RESET]);
    writeFileSync(
      join(repo, ".git", "config"),
      '[credential "https://github.com"]\n\thelper = store\n\thelper = \n; cleared again\n',
    );
    expect(gitHelperResetParameters(repo)).toEqual([GITHUB_RESET, GITLAB_RESET]);
  });
});
