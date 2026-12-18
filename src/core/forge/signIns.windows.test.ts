import { execFile, execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { githubCliFor, readGitHubCliToken } from "./githubCli";
import { ForgeSignInStore, ForgeSignIns } from "./signIns";

const run = promisify(execFile);
const TOKEN = "gho_windows_cli_0123456789";
const LOOPBACK = "127.0.0.1";

/** The environment without any GIT_* setting: config parameters, exec path and repository overrides can reroute a git child. */
function withoutGitSettings(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
}

/**
 * A Windows computer whose GitHub CLI is `gh.exe` in a folder with spaces:
 * the app offers it, keeps its drive path where the git helper can read it
 * back, and git then reads a repository with the token it prints. The
 * POSIX cases live in signIns.test.ts.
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

  // Git for Windows keeps its shell and core tools in the install's usr/bin,
  // wherever that install is (system-wide or per user); its openssl may sit
  // there or in mingw64/bin.
  function gitRoot(): string {
    const exec = execFileSync("git", ["--exec-path"], {
      encoding: "utf8",
      env: withoutGitSettings(),
    }).trim();
    return resolve(exec, "..", "..", "..");
  }

  function gitUsrBin(): string {
    const folder = join(gitRoot(), "usr", "bin");
    if (!existsSync(join(folder, "sh.exe")))
      throw new Error("Git for Windows has no usr/bin/sh.exe");
    return folder;
  }

  function opensslFolder(): string {
    const root = gitRoot();
    const found = [join(root, "usr", "bin"), join(root, "mingw64", "bin")].find((folder) =>
      existsSync(join(folder, "openssl.exe")),
    );
    if (!found) throw new Error("Git for Windows has no openssl");
    return found;
  }

  it("offers GitHub CLI, keeps no token, reloads, and lets git read a repository with it", async () => {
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

      // The helper names a sign-in by the host git asks about; a loopback server
      // is asked about by its address, so it gets the same disposable record.
      mkdirSync(join(forges, LOOPBACK), { recursive: true });
      writeFileSync(join(forges, LOOPBACK, "sign-in.json"), file);
    } finally {
      process.env.PATH = savedPath;
    }

    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", `/CN=${LOOPBACK}`].concat([
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
      ]),
      {
        stdio: "ignore",
        env: { ...withoutGitSettings(), PATH: `${opensslFolder()};${process.env.PATH}` },
      },
    );
    const seen: string[] = [];
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const advert = (line: string) => `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
    const server = createServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      (request, response) => {
        const auth = request.headers.authorization ?? "";
        seen.push(Buffer.from(auth.replace(/^Basic /, ""), "base64").toString());
        if (auth === "") {
          response.writeHead(401, { "WWW-Authenticate": 'Basic realm="git"' }).end();
          return;
        }
        response.writeHead(200, { "Content-Type": "application/x-git-upload-pack-advertisement" });
        response.end(
          `${advert("# service=git-upload-pack\n")}0000${advert(`${sha} HEAD\0multi_ack\n`)}0000`,
        );
      },
    );
    await new Promise<void>((done) => server.listen(0, LOOPBACK, done));
    try {
      const port = (server.address() as AddressInfo).port;
      const askpass = join(__dirname, "../../../resources/git-askpass").replaceAll("\\", "/");
      // No user or system git configuration, proxy or credential manager may
      // reach the child: an empty global file stands in for the person's own.
      const emptyConfig = join(dir, "empty.gitconfig");
      writeFileSync(emptyConfig, "");
      const rest = Object.fromEntries(
        Object.entries(withoutGitSettings()).filter(
          ([name]) => !/^(all|https?)_proxy$/i.test(name),
        ),
      );
      const lsRemote = () =>
        run(
          "git",
          [
            "-c",
            "protocol.version=0",
            "-c",
            "http.sslBackend=schannel",
            "-c",
            "http.sslVerify=false",
            "-c",
            "credential.helper=",
            "ls-remote",
            "--",
            `https://${LOOPBACK}:${port}/acme/meter.git`,
            "HEAD",
          ],
          {
            cwd: dir,
            timeout: 20000,
            env: {
              ...rest,
              GIT_CONFIG_GLOBAL: emptyConfig,
              GIT_CONFIG_NOSYSTEM: "1",
              NO_PROXY: LOOPBACK,
              GIT_ASKPASS: askpass,
              GIT_TERMINAL_PROMPT: "0",
              INFINITARY_GIT_SIGNIN_DIR: forges,
              NODE_OPTIONS: nodeOptions,
            },
          },
        );
      const out = await lsRemote();
      expect(out.stdout).toBe(`${sha}\tHEAD\n`);
      expect(seen).toContain(`x-access-token:${TOKEN}`);

      // A program path in the backslash form the app never saves: the helper
      // cannot read it back, answers nothing, and git fails instead of reading.
      seen.length = 0;
      writeFileSync(
        join(forges, LOOPBACK, "sign-in.json"),
        JSON.stringify({ way: "cli", program: join(binDir, "gh.exe") }),
      );
      await expect(lsRemote()).rejects.toMatchObject({ code: 128 });
      expect(seen.some((line) => line.includes(TOKEN))).toBe(false);
    } finally {
      server.close();
    }
  }, 60_000);

  it("offers nothing and refuses a sign-in when no gh.exe is on the search path", async () => {
    const savedPath = process.env.PATH;
    const empty = join(dir, "no-gh");
    mkdirSync(empty, { recursive: true });
    process.env.PATH = empty;
    try {
      const none = service();
      expect(none.view().githubCli).toBeFalsy();
      expect(await none.signInWithCli("github.com")).toEqual({
        ok: false,
        problem: "missing",
        host: "github.com",
      });
    } finally {
      process.env.PATH = savedPath;
    }
  });

  // Git for Windows runs the helper under its own sh, which reports MINGW from
  // `uname`. A `uname` that says Linux puts the script on its Unix branch, so
  // this runs the real helper there, with no Linux or macOS computer needed.
  it("keeps the helper's Unix branch: a Unix program path answers and a drive path is refused", () => {
    const unixTools = gitUsrBin();
    const stubs = join(dir, "unix-stubs");
    const signIns = join(dir, "unix-forges");
    mkdirSync(join(signIns, "github.com"), { recursive: true });
    mkdirSync(stubs, { recursive: true });
    writeFileSync(join(stubs, "uname"), "#!/bin/sh\necho Linux\n");
    const unixGh = join(stubs, "gh-unix");
    writeFileSync(unixGh, "#!/bin/sh\necho gho_unix_branch_0123456789\n");
    const inGitShell = (path: string) =>
      path.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll("\\", "/");
    const answer = (program: string) => {
      writeFileSync(
        join(signIns, "github.com", "sign-in.json"),
        JSON.stringify({ way: "cli", program }),
      );
      return spawnSync(
        join(unixTools, "sh.exe"),
        [
          join(__dirname, "../../../resources/git-askpass").replaceAll("\\", "/"),
          "Password for 'https://x-access-token@github.com': ",
        ],
        {
          encoding: "utf8",
          cwd: dir,
          env: {
            ...withoutGitSettings(),
            PATH: `${stubs};${unixTools};${process.env.PATH}`,
            INFINITARY_GIT_SIGNIN_DIR: signIns.replaceAll("\\", "/"),
          },
        },
      );
    };
    const unix = answer(inGitShell(unixGh));
    expect([unix.status, unix.stdout]).toEqual([0, "gho_unix_branch_0123456789\n"]);
    const drive = answer(unixGh.replaceAll("\\", "/"));
    expect([drive.status, drive.stdout]).toEqual([1, ""]);
  });
});
