import { execFile } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { captureLoginPath, configureSettingsPath, resetLoginPathForTests } from "../hostEnv";
import { writeLoginShellStub } from "../loginShellStub";
import { readLoginShellPath } from "../userBin";
import { claudeEnvFor } from "./claudeCli";

/**
 * The Claude client runs on the login the person's own `claude` runs on
 * (docs/claude-client.md, "The login the client uses"). Where a person's
 * terminal sets `CLAUDE_CODE_OAUTH_TOKEN`, that is the login the plain
 * client uses and it never reads the Keychain; an app opened from the Dock
 * or started by launchd carries no shell variables, so the client would fall
 * to whatever the Keychain holds - another account, another organization -
 * and be refused. The token is read from the person's interactive shell the
 * way the search path is (`captureLoginPath`), and only the client gets it.
 *
 * Every token here is a made-up string; nothing reads a real login, the
 * Keychain or the network.
 */

const TERMINAL_TOKEN = "sk-ant-oat01-terminal-token-not-a-real-token-0123456789";
const OTHER_TOKEN = "sk-ant-oat01-launch-token-not-a-real-token-9876543210";
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * A stand-in `claude` that answers as the provider did for the captain's
 * client: with the terminal's token it is on the login that is allowed; with
 * none it falls to the Keychain's, another organization, and is refused.
 */
function writeStandInClient(dir: string): string {
  const path = join(dir, "claude");
  writeFileSync(
    path,
    `#!/bin/sh
if [ "$CLAUDE_CODE_OAUTH_TOKEN" = '${TERMINAL_TOKEN}' ]; then
  echo ok
  exit 0
fi
echo '403 {"type":"error","error":{"type":"permission_error","message":"oauth_not_allowed_for_organization"}}' >&2
exit 1
`,
  );
  chmodSync(path, 0o755);
  return path;
}

function runClient(
  executable: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(executable, ["-p", "say ok"], { env }, (error, stdout, stderr) => {
      const code = error && typeof error.code === "number" ? error.code : error ? 1 : 0;
      resolve({ code, stdout: String(stdout).trim(), stderr: String(stderr).trim() });
    });
  });
}

describe("the Claude client's token, from the person's terminal", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetLoginPathForTests();
    // What launchd and the Dock hand an app: system folders and no shell variables.
    process.env.PATH = SYSTEM_PATH;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  });

  afterEach(() => {
    resetLoginPathForTests();
    vi.restoreAllMocks();
    for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
    Object.assign(process.env, savedEnv);
  });

  /** A shell whose `.zshrc` (the interactive file) exports the token and whose login file does not. */
  function shellThatExportsInItsInteractiveFile(dir: string, extra = ""): { log: string } {
    const stub = writeLoginShellStub(join(dir, "shell"), {
      interactive: `export CLAUDE_CODE_OAUTH_TOKEN='${TERMINAL_TOKEN}'\n${extra}`,
    });
    process.env.SHELL = stub.shell;
    return stub;
  }

  it("keeps the token the process environment carries, as the plain client reads it", () => {
    const env = claudeEnvFor({ PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: TERMINAL_TOKEN });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TERMINAL_TOKEN);
  });

  it("still removes every other ambient credential and address", () => {
    const env = claudeEnvFor({
      PATH: "/usr/bin",
      CLAUDE_CODE_OAUTH_TOKEN: TERMINAL_TOKEN,
      CLAUDE_CODE_OAUTH_REFRESH_TOKEN: "ambient",
      ANTHROPIC_API_KEY: "ambient",
      ANTHROPIC_AUTH_TOKEN: "ambient",
      ANTHROPIC_BASE_URL: "https://elsewhere",
      CLAUDE_CONFIG_DIR: "/some/other/account",
    });
    for (const key of [
      "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
      "CLAUDE_CONFIG_DIR",
    ]) {
      expect(env[key], key).toBeUndefined();
    }
  });

  it("reads the token only from an interactive shell: a login-only shell never sees .zshrc", async () => {
    shellThatExportsInItsInteractiveFile(scratchDir("infinitary-terminal-token-"));
    const loginOnly = await readLoginShellPath(process.env, "login");
    expect("claudeKeys" in loginOnly && loginOnly.claudeKeys).toEqual({});
  });

  it("gives a Dock or launchd launch, which has no token of its own, the one its terminal sets", async () => {
    const dir = scratchDir("infinitary-terminal-token-");
    shellThatExportsInItsInteractiveFile(dir);

    const capture = await captureLoginPath();
    expect(capture.source).toBe("interactive");
    expect(capture.claudeKeys?.CLAUDE_CODE_OAUTH_TOKEN).toBe(TERMINAL_TOKEN);

    // The default environment is the host's, which here has no token.
    expect(process.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(claudeEnvFor().CLAUDE_CODE_OAUTH_TOKEN).toBe(TERMINAL_TOKEN);
  });

  it("replays the launchd run: the client is answered on the terminal's login, not refused on the Keychain's", async () => {
    const dir = scratchDir("infinitary-terminal-token-");
    shellThatExportsInItsInteractiveFile(dir);
    const client = writeStandInClient(dir);

    // Without a token the stand-in client is what the captain saw.
    const refused = await runClient(client, { PATH: SYSTEM_PATH });
    expect(refused).toMatchObject({ code: 1 });
    expect(refused.stderr).toContain("oauth_not_allowed_for_organization");

    await captureLoginPath();
    const answered = await runClient(client, claudeEnvFor());
    expect(answered).toEqual({ code: 0, stdout: "ok", stderr: "" });
  });

  it("lets a token the launch itself carries win over the shell's", async () => {
    shellThatExportsInItsInteractiveFile(scratchDir("infinitary-terminal-token-"));
    process.env.CLAUDE_CODE_OAUTH_TOKEN = OTHER_TOKEN;
    await captureLoginPath();
    expect(claudeEnvFor().CLAUDE_CODE_OAUTH_TOKEN).toBe(OTHER_TOKEN);
  });

  it("takes nothing else of the shell's credentials, and never logs the token", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    shellThatExportsInItsInteractiveFile(
      scratchDir("infinitary-terminal-token-"),
      `export ANTHROPIC_API_KEY=do-not-read
export ANTHROPIC_AUTH_TOKEN=do-not-read
export CLAUDE_CODE_OAUTH_REFRESH_TOKEN=do-not-read
export UNRELATED_SECRET=do-not-read`,
    );

    const capture = await captureLoginPath();
    const env = claudeEnvFor();
    expect(Object.keys(capture.claudeKeys ?? {})).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
    for (const key of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
      "UNRELATED_SECRET",
    ]) {
      expect(env[key], key).toBeUndefined();
    }
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(TERMINAL_TOKEN);
    const written = [...info.mock.calls, ...warn.mock.calls, ...log.mock.calls]
      .flat()
      .map(String)
      .join("\n");
    expect(written).toContain("[host-env]");
    expect(written).not.toContain(TERMINAL_TOKEN);
  });

  it("asks no shell for a run started with a settings file, so it carries no token", async () => {
    const stub = shellThatExportsInItsInteractiveFile(scratchDir("infinitary-terminal-token-"));
    configureSettingsPath(["/usr/bin", "/bin"]);
    await captureLoginPath();
    expect(existsSync(stub.log)).toBe(false);
    expect(claudeEnvFor().CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });
});
