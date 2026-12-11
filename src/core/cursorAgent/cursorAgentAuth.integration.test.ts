import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { CLIENT_MISSING } from "@shared/claudeClient";
import {
  CURSOR_AGENT_PROVIDER_ID,
  cursorAgentChipInstallNote,
  cursorAgentMissingText,
} from "@shared/cursorAgent";
import type { AuthNotice } from "@shared/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GrokScenario } from "../../../tests/helpers/grokStandIn";
import { ownerAlive } from "../../../tests/helpers/runTempRoot";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { AuthInteractionBridge } from "../pi/piAuth";
import { CURSOR_AGENT_LOGIN_WORDS, CursorAgentAuthBackend } from "./cursorAgentAuth";

/**
 * Intent: outside request #379, with `docs/cursor-agent-client.md` -
 * Connect runs the program's own sign-in and the app never reads, copies or
 * sends its token, in an app-owned folder away from the person's own rules
 * and MCP servers. The stand-in (`tests/helpers/grokStandIn.ts`) plays Grok Build's
 * `login` and `logout` as a real child process; no Cursor sign-in is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/grokStandIn.ts");

/**
 * The program's own words around Cursor's page, read from a real
 * `grok login` (2.0.15) with the sign-in's own challenge and id replaced by
 * placeholders.
 */
const LINK =
  "https://cursor.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3Dexample-challenge%26uuid%3D00000000-0000-0000-0000-000000000000%26mode%3Dlogin%26redirectTarget%3Dcli%26surface%3Dgrok-build%26signInStarted%3D1&force_login=true&force_authkit=1";
const LOGIN_WORDS = `Open this URL in a browser to sign in:\n\n  ${LINK}\n\nWaiting for the sign-in to finish...\n`;

afterEach(() => {
  vi.unstubAllEnvs();
});

function setUp(
  scenario: GrokScenario,
  options: { loginTimeoutMs?: number; logoutTimeoutMs?: number } = {},
) {
  const root = scratchDir("infinitary-cursor-agent-auth-");
  const scenarioPath = join(root, "scenario.json");
  const logPath = join(root, "grok-log.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  const account = {
    providerId: CURSOR_AGENT_PROVIDER_ID,
    accountId: "acct_cursor",
    dir: join(root, "accounts", "cursor-agent", "acct_cursor"),
  };
  const backend = new CursorAgentAuthBackend({
    program: () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] }),
    platform: "darwin",
    ...options,
  });
  const notices: AuthNotice[] = [];
  const opened: string[] = [];
  const controller = new AbortController();
  const bridge: AuthInteractionBridge = {
    prompt: async () => {
      throw new Error("The Cursor sign-in asks nothing in the app.");
    },
    notify: (notice) => notices.push(notice),
    openExternal: async (url) => {
      opened.push(url);
    },
    signal: controller.signal,
  };
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const starts = () =>
    log().flatMap((entry) =>
      Array.isArray(entry.args)
        ? [entry as { pid: number; args: string[]; cwd: string; env: Record<string, unknown> }]
        : [],
    );
  /** Every program the backend started, by its process id. */
  const programs = () => starts().map((start) => start.pid);
  const home = join(account.dir, "home");
  const login = (type: "oauth" | "api_key" = "oauth") =>
    backend.login({ ...account, type, bridge });
  return {
    backend,
    account,
    home,
    login,
    notices,
    opened,
    log,
    starts,
    programs,
    stop: () => controller.abort(),
  };
}

describe("signing in to Cursor through Grok Build", () => {
  it("runs the program's own sign-in in the account's folder, opens Cursor's page once, and checks only that a sign-in was saved", async () => {
    // A variable of the program's own or xAI's could point it at the person's sign-in or key.
    vi.stubEnv("XAI_API_KEY", "xai-person-key");
    vi.stubEnv("GROK_HOME", "/Users/person/.grok");
    vi.stubEnv("SHELL", "/bin/zsh");
    const run = setUp({ login: { stderr: LOGIN_WORDS, exit: 0 } });
    expect(run.backend.authTypes(CURSOR_AGENT_PROVIDER_ID)).toEqual(["oauth"]);
    expect(run.backend.unavailable()).toBeUndefined();
    await expect(run.backend.health(run.account)).resolves.toEqual({ state: "unsigned" });

    await run.login();

    const [start] = run.starts();
    expect(start?.args).toEqual(["login"]);
    expect(start?.cwd).toBe(realpathSync(run.home));
    // The program's own browser command opens nothing beside the app's.
    expect(start?.env).toEqual({
      HOME: run.home,
      GROK_HOME: join(run.home, ".grok"),
      USERPROFILE: process.env.USERPROFILE ?? null,
      BROWSER: "/usr/bin/true",
      GROK_DISABLE_AUTOUPDATER: "1",
      // The person's own: only a crewmate's session names the account's shell.
      SHELL: "/bin/zsh",
      leaked: [],
    });
    expect(readFileSync(join(run.home, ".grok", "config.toml"), "utf8")).toContain(
      "[auth]\nforce_cursor_sign_in = true",
    );
    expect(existsSync(join(run.home, ".infinitary"))).toBe(false);
    expect(run.opened).toEqual([LINK]);
    expect(run.notices.map((notice) => [notice.kind, notice.message, notice.url])).toEqual([
      ["progress", CURSOR_AGENT_LOGIN_WORDS.opening, undefined],
      ["auth_url", CURSOR_AGENT_LOGIN_WORDS.finish, LINK],
    ]);

    // The app reads no part of the saved sign-in: one it could not read still counts.
    chmodSync(join(run.home, ".grok", "auth.json"), 0o000);
    await expect(run.backend.health(run.account)).resolves.toEqual({
      state: "healthy",
      authType: "oauth",
    });
    expect(run.backend.binding(run.account)).toEqual({
      via: "cursor-agent-folder",
      home: run.home,
    });
  });

  it("says the sign-in did not finish when the program ends without one", async () => {
    const failed = setUp({ login: { stderr: LOGIN_WORDS, exit: 1 } });
    await expect(failed.login()).rejects.toThrow(CURSOR_AGENT_LOGIN_WORDS.unfinished);
    await expect(failed.backend.health(failed.account)).resolves.toEqual({ state: "unsigned" });

    const unsaved = setUp({ login: { stderr: LOGIN_WORDS, exit: 0, saveSignIn: false } });
    await expect(unsaved.login()).rejects.toThrow(CURSOR_AGENT_LOGIN_WORDS.noToken);
  });

  it("stops the program when the person stops the sign-in, or when it runs past its limit", async () => {
    const stopped = setUp({ login: { stderr: LOGIN_WORDS, hang: true } });
    const login = stopped.login();
    await vi.waitFor(() => expect(stopped.opened).toEqual([LINK]));
    stopped.stop();
    await expect(login).rejects.toThrow("The sign-in was stopped.");
    expect(stopped.programs().filter(ownerAlive)).toEqual([]);
    await expect(stopped.backend.health(stopped.account)).resolves.toEqual({ state: "unsigned" });

    const slow = setUp({ login: { stderr: LOGIN_WORDS, hang: true } }, { loginTimeoutMs: 300 });
    await expect(slow.login()).rejects.toThrow(CURSOR_AGENT_LOGIN_WORDS.timedOut);
    expect(slow.programs().filter(ownerAlive)).toEqual([]);
    await expect(slow.backend.health(slow.account)).resolves.toEqual({ state: "unsigned" });
  });

  it("removes the account's folder when the program's sign-out runs past its limit", async () => {
    const run = setUp(
      { login: { stderr: LOGIN_WORDS, exit: 0 }, logout: { hang: true } },
      { logoutTimeoutMs: 300 },
    );
    await run.login();
    await expect(run.backend.logout(run.account)).resolves.toEqual({ login: "signed-out" });
    expect(run.programs().filter(ownerAlive)).toEqual([]);
    expect(existsSync(run.home)).toBe(false);
  });

  // Windows ends a program at once when asked to stop and runs none of its
  // own handling, so a program that ignores, answers or talks through a stop
  // exists only elsewhere.
  describe.skipIf(process.platform === "win32")("when the program handles a stop itself", () => {
    it("ends a sign-in whose program will not stop, and never reads a stopped one as finished", async () => {
      const stubborn = setUp(
        { login: { stderr: LOGIN_WORDS, hang: true, onStop: "ignore" } },
        { loginTimeoutMs: 300 },
      );
      await expect(stubborn.login()).rejects.toThrow(CURSOR_AGENT_LOGIN_WORDS.timedOut);
      expect(stubborn.log()).toContainEqual({ stopped: true });
      expect(stubborn.programs().filter(ownerAlive)).toEqual([]);

      const finishing = setUp({ login: { stderr: LOGIN_WORDS, hang: true, onStop: "finish" } });
      const login = finishing.login();
      await vi.waitFor(() => expect(finishing.opened).toEqual([LINK]));
      finishing.stop();
      await expect(login).rejects.toThrow("The sign-in was stopped.");
      expect(finishing.log()).toContainEqual({ stopped: true });
    });

    it("opens no page for a link the program prints as it is stopped", async () => {
      const late = setUp({
        login: { hang: true, onStop: "ignore", stopWords: LOGIN_WORDS },
      });
      const login = late.login();
      await vi.waitFor(() => expect(late.starts()).toHaveLength(1));
      late.stop();
      await expect(login).rejects.toThrow("The sign-in was stopped.");
      expect(late.log()).toContainEqual({ stopped: true });
      expect(late.opened).toEqual([]);
      expect(late.notices.map((notice) => notice.kind)).toEqual(["progress"]);
    });

    it("removes the account's folder when the program's sign-out will not end", async () => {
      const run = setUp(
        { login: { stderr: LOGIN_WORDS, exit: 0 }, logout: { hang: true, onStop: "ignore" } },
        { logoutTimeoutMs: 300 },
      );
      await run.login();
      await expect(run.backend.logout(run.account)).resolves.toEqual({ login: "signed-out" });
      expect(run.log()).toContainEqual({ stopped: true });
      expect(run.programs().filter(ownerAlive)).toEqual([]);
      expect(existsSync(run.home)).toBe(false);
    });
  });

  it("signs out through the program, then removes the account's folder", async () => {
    const run = setUp({ login: { stderr: LOGIN_WORDS, exit: 0 } });
    await run.login();
    await expect(run.backend.logout(run.account)).resolves.toEqual({ login: "signed-out" });
    expect(run.starts().map((start) => start.args)).toEqual([["login"], ["logout"]]);
    expect(existsSync(run.home)).toBe(false);
    await expect(run.backend.health(run.account)).resolves.toEqual({ state: "unsigned" });
  });

  it("refuses a key, since a Cursor plan signs in through the program", async () => {
    const run = setUp({});
    await expect(run.login("api_key")).rejects.toThrow(CURSOR_AGENT_LOGIN_WORDS.keyRefused);
    expect(run.starts()).toEqual([]);
  });

  it("keeps the chip with a note when the program is not on this computer", async () => {
    const backend = new CursorAgentAuthBackend({ program: () => undefined });
    const account = {
      providerId: CURSOR_AGENT_PROVIDER_ID,
      accountId: "acct_cursor",
      dir: scratchDir("infinitary-cursor-agent-missing-"),
    };
    expect(backend.authTypes(CURSOR_AGENT_PROVIDER_ID)).toEqual([]);
    expect(backend.unavailable()).toEqual({
      note: cursorAgentChipInstallNote(),
      detail: cursorAgentMissingText(),
    });
    await expect(backend.health(account)).resolves.toEqual({
      state: "degraded",
      reason: CLIENT_MISSING,
      detail: cursorAgentMissingText(),
    });
    await expect(
      backend.login({
        ...account,
        type: "oauth",
        bridge: { prompt: async () => "", notify: () => {}, openExternal: async () => {} },
      }),
    ).rejects.toThrow(cursorAgentMissingText());
  });
});

// The maintainer's review of the Cursor backend: the stand-in's sign-in and
// sign-out write and delete `auth.json`, so a run that names no folder of
// its own must never reach the person's real `$HOME/.grok`.
describe("the scripted stand-in for Grok Build", () => {
  it("refuses to start without GROK_HOME, leaving a sign-in in $HOME/.grok as it was", () => {
    const root = scratchDir("infinitary-cursor-agent-stand-in-");
    const scenarioPath = join(root, "scenario.json");
    const logPath = join(root, "grok-log.jsonl");
    writeFileSync(scenarioPath, JSON.stringify({ login: { exit: 0 }, logout: {} }));
    const person = join(root, "person");
    mkdirSync(join(person, ".grok"), { recursive: true });
    const signIn = join(person, ".grok", "auth.json");
    writeFileSync(signIn, '{"person":"their own sign-in"}');
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: person, USERPROFILE: person };
    delete env.GROK_HOME;
    for (const command of ["login", "logout"]) {
      const run = spawnSync(process.execPath, [STAND_IN, scenarioPath, logPath, command], {
        env,
        encoding: "utf8",
      });
      expect({ command, status: run.status, stderr: run.stderr }).toEqual({
        command,
        status: 2,
        stderr: "grokStandIn: GROK_HOME is unset, so it starts nothing.\n",
      });
    }
    expect(readFileSync(signIn, "utf8")).toBe('{"person":"their own sign-in"}');
  });
});
