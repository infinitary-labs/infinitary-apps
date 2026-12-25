import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { githubCliFor, readGitHubCliToken } from "./githubCli";
import { ForgeSignInStore, ForgeSignIns } from "./signIns";

const TOKEN = "gho_windows_cli_0123456789";

/**
 * A Windows computer whose GitHub CLI is `gh.exe` in a folder with spaces:
 * the app offers it, keeps its drive path with forward slashes, and
 * reads the token it prints for git. The POSIX cases live in signIns.test.ts.
 */
describe.runIf(process.platform === "win32")("a sign-in through GitHub CLI on Windows", () => {
  let dir = "";
  let binDir = "";
  let forges = "";
  let nodeOptions = "";

  // A copy of node.exe stands in for gh.exe: the preloaded stub answers
  // `auth token` and exits before node looks for a script.
  beforeAll(() => {
    dir = scratchDir("infinitary win gh ");
    binDir = join(dir, "GitHub CLI", "bin");
    forges = join(dir, "forges");
    const stub = join(dir, "gh-stub.cjs");
    mkdirSync(binDir, { recursive: true });
    copyFileSync(process.execPath, join(binDir, "gh.exe"));
    writeFileSync(
      stub,
      [
        `if (process.argv.includes("token")) { process.stdout.write("${TOKEN}\\n"); process.exit(0); }`,
        `process.stderr.write("no oauth token found\\n"); process.exit(1);`,
      ].join(";"),
    );
    // NODE_OPTIONS splits on spaces unless a value is double-quoted.
    nodeOptions = `--require="${stub.replaceAll("\\", "/")}"`;
  });

  function service() {
    const cli = githubCliFor({ packaged: true });
    return new ForgeSignIns({
      store: new ForgeSignInStore(forges),
      providers: [
        {
          host: "github.com",
          name: "GitHub",
          start: async () => {
            throw new Error("not used");
          },
          wait: async () => ({ outcome: "denied" }),
          whoAmI: async () => ({ state: "ok", login: "octo", scopes: ["repo"] }),
        },
      ],
      projectsOn: () => 1,
      push: () => {},
      onHealthChange: () => {},
      cli: {
        ...cli,
        token: (program, host) => {
          // A discovery regression could hand over an installed gh.exe, which holds a real account.
          if (program !== join(binDir, "gh.exe").replaceAll("\\", "/")) {
            throw new Error(`refusing to run ${program}: not the scratch gh.exe`);
          }
          return readGitHubCliToken(program, host, { ...process.env, NODE_OPTIONS: nodeOptions });
        },
      },
    });
  }

  it("offers GitHub CLI, keeps no token, reloads, and reads the token for git through the app", async () => {
    const savedPath = process.env.PATH;
    // The lookup reads the process search path; the suite refuses a test that leaves it changed.
    process.env.PATH = `${binDir};${savedPath}`;
    try {
      const first = service();
      expect(first.view().githubCli).toBe(true);
      expect(await first.signInWithCli("github.com")).toEqual({ ok: true, host: "github.com" });

      const file = readFileSync(join(forges, "github.com", "sign-in.json"), "utf8");
      expect(file).not.toContain(TOKEN);
      expect(JSON.parse(file)).toMatchObject({
        way: "cli",
        program: join(binDir, "gh.exe").replaceAll("\\", "/"),
      });

      const reloaded = service();
      expect(reloaded.view().signIns).toMatchObject([{ host: "github.com", way: "cli" }]);
      expect(await reloaded.token("github.com")).toBe(TOKEN);

      expect(await reloaded.gitSignIn("github.com")).toEqual({
        user: "x-access-token",
        token: TOKEN,
      });
    } finally {
      process.env.PATH = savedPath;
    }
  });

  // The app also searches the person's saved search path, so a gh.exe they installed can still be found; this folder holds only the names a native launch cannot run.
  it("does not take a gh or gh.cmd for GitHub CLI", () => {
    const savedPath = process.env.PATH;
    const shims = join(dir, "no-gh");
    mkdirSync(shims, { recursive: true });
    writeFileSync(join(shims, "gh.cmd"), "@echo off\r\n");
    writeFileSync(join(shims, "gh"), "#!/bin/sh\n");
    process.env.PATH = shims;
    try {
      expect(
        githubCliFor({ packaged: true }).find()?.startsWith(shims.replaceAll("\\", "/")),
      ).not.toBe(true);
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
