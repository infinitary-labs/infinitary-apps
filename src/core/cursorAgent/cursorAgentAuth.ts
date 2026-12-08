import { type ChildProcess, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { CLIENT_MISSING } from "@shared/claudeClient";
import {
  CURSOR_AGENT_PROVIDER_ID,
  cursorAgentChipInstallNote,
  cursorAgentMissingText,
} from "@shared/cursorAgent";
import * as m from "@shared/i18n/messages.generated";
import {
  type AccountBackend,
  type AccountBinding,
  type AccountLoginRequest,
  type AccountRef,
  type AccountStatus,
  type LogoutOutcome,
  statusFromHealth,
} from "../accounts/accountBackend";
import type { CredentialHealth, RenewalOutcome } from "../accounts/credentialHealth";
import { signInLink } from "../antigravity/antigravityAuth";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import {
  cursorAgentAccountHome,
  cursorAgentEnv,
  ensureCursorAgentHome,
  hasCursorAgentTokenFile,
} from "./cursorAgentFolder";
import { resolveGrokExecutable } from "./grokExecutable";

/**
 * The account backend for a Cursor plan run through Grok Build, Cursor's
 * agent program the person installed (outside request #379;
 * docs/cursor-agent-client.md). Each account keeps the program's home at
 * `accounts/cursor-agent/<id>/home` (`cursorAgentFolder.ts`), signs in with
 * the program's own `grok login` there, which goes through Cursor's page, and
 * leaves the sign-in to the program: Infinitary never reads, copies or sends
 * what it saves, and asks only whether the file exists.
 */

/** How long the program's own sign-in may take, a browser page included: the program's own limit. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/** How long the program's own sign-out may take before the folder goes anyway. */
const LOGOUT_TIMEOUT_MS = 10_000;

/** How long the program may take to end once asked before it is killed. */
const STOP_GRACE_MS = 2_000;

/**
 * The program opens a sign-in page with the command `BROWSER` names, which
 * this keeps from opening one of its own beside the app's (Claude's sign-in
 * does the same, `NO_BROWSER`). Windows has no such command; there the
 * program, run without a terminal, opens none.
 */
const NO_BROWSER = "/usr/bin/true";

/** The sign-in's words, read when said so they speak the current language. */
export const CURSOR_AGENT_LOGIN_WORDS = {
  get opening() {
    return m.accountsCursorAgentLoginOpening();
  },
  get finish() {
    return m.accountsCursorAgentLoginFinish();
  },
  get unfinished() {
    return m.accountsCursorAgentLoginUnfinished();
  },
  get timedOut() {
    return m.accountsCursorAgentLoginTimedOut();
  },
  get keyRefused() {
    return m.accountsCursorAgentLoginKeyRefused();
  },
  get noToken() {
    return m.accountsCursorAgentLoginNoToken();
  },
};

/**
 * How the backend and sessions start the program: the command and any
 * leading arguments, to which each use adds its own (`login`, `logout`,
 * `inspect --json`, `agent stdio`). A stand-in replaces it in tests.
 */
export type GrokProgram = (
  env: NodeJS.ProcessEnv,
) => { command: string; args: string[] } | undefined;

export const defaultGrokProgram: GrokProgram = (env) => {
  const command = resolveGrokExecutable(env);
  return command ? { command, args: [] } : undefined;
};

export type CursorAgentAuthBackendOptions = {
  /** Where the program is; the installed `grok` by default. */
  program?: GrokProgram;
  /** The environment the program runs in; the host's by default. */
  env?: () => NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  loginTimeoutMs?: number;
  logoutTimeoutMs?: number;
};

export class CursorAgentAuthBackend implements AccountBackend {
  readonly id = "cursor-agent" as const;
  private readonly program: GrokProgram;
  private readonly env: () => NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly loginTimeoutMs: number;
  private readonly logoutTimeoutMs: number;

  constructor(options: CursorAgentAuthBackendOptions = {}) {
    this.program = options.program ?? defaultGrokProgram;
    this.env = options.env ?? (() => hostEnv());
    this.platform = options.platform ?? hostPlatform();
    this.loginTimeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    this.logoutTimeoutMs = options.logoutTimeoutMs ?? LOGOUT_TIMEOUT_MS;
  }

  private installed(): boolean {
    return this.program(this.env()) !== undefined;
  }

  /** A Cursor plan signs in through the program; there is no key to paste here. */
  authTypes(providerId: string): ("oauth" | "api_key")[] {
    return providerId === CURSOR_AGENT_PROVIDER_ID && this.installed() ? ["oauth"] : [];
  }

  /** No program on this computer: the chip stays, disabled, and says so. */
  unavailable(): { note: string; detail: string } | undefined {
    return this.installed()
      ? undefined
      : { note: cursorAgentChipInstallNote(), detail: cursorAgentMissingText() };
  }

  /**
   * Runs the program's own sign-in (`grok login`) in the account's home,
   * where the folder's config sends it through Cursor's page, hands the page
   * to the person's browser, and checks afterward that the program saved a
   * sign-in there, without reading it.
   */
  async login(request: AccountLoginRequest): Promise<void> {
    if (request.type !== "oauth") throw new Error(CURSOR_AGENT_LOGIN_WORDS.keyRefused);
    const env = this.env();
    const program = this.program(env);
    if (!program) throw new Error(cursorAgentMissingText());
    const home = cursorAgentAccountHome(request.dir);
    ensureCursorAgentHome(home, env, this.platform);
    await this.programLogin(request, env, program, home);
    if (!hasCursorAgentTokenFile(home)) throw new Error(CURSOR_AGENT_LOGIN_WORDS.noToken);
  }

  private async programLogin(
    request: AccountLoginRequest,
    env: NodeJS.ProcessEnv,
    program: { command: string; args: string[] },
    home: string,
  ): Promise<void> {
    const { bridge } = request;
    const where = { providerId: request.providerId, accountId: request.accountId };
    bridge.notify({ ...where, kind: "progress", message: CURSOR_AGENT_LOGIN_WORDS.opening });
    const launchEnv = cursorAgentEnv(env, home, this.platform);
    if (this.platform !== "win32") launchEnv.BROWSER = NO_BROWSER;
    const child = spawn(program.command, [...program.args, "login"], {
      cwd: home,
      env: launchEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    let opened = false;
    let stopping = false;
    let timedOut = false;
    const stop = () => {
      stopping = true;
      stopChild(child);
    };
    bridge.signal?.addEventListener("abort", stop, { once: true });
    if (bridge.signal?.aborted) stop();
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, this.loginTimeoutMs);
    timer.unref?.();
    // The program prints its page on standard error; either stream is read.
    // A link printed while the program is being stopped, or after it ended,
    // opens no page: the person stopped this sign-in.
    const read = (chunk: Buffer) => {
      if (opened || stopping) return;
      output += chunk.toString("utf8");
      const link = signInLink(output);
      if (!link) return;
      opened = true;
      const notice = {
        ...where,
        kind: "auth_url" as const,
        message: CURSOR_AGENT_LOGIN_WORDS.finish,
        url: link,
      };
      bridge.notify(notice);
      void bridge.openExternal(link).catch(() => {
        bridge.notify({ ...notice, openFailed: true });
      });
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    // The program's own exit ends the sign-in, even while something it
    // started still holds its output open.
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    }).finally(() => {
      stopping = true;
      clearTimeout(timer);
      bridge.signal?.removeEventListener("abort", stop);
      child.stdout?.off("data", read);
      child.stderr?.off("data", read);
      child.stdout?.destroy();
      child.stderr?.destroy();
    });
    // A sign-in stopped or out of time is never a success, whatever the
    // program said as it ended.
    if (bridge.signal?.aborted) throw new Error("The sign-in was stopped.");
    if (timedOut) throw new Error(CURSOR_AGENT_LOGIN_WORDS.timedOut);
    if (code === 0) return;
    throw new Error(CURSOR_AGENT_LOGIN_WORDS.unfinished);
  }

  /**
   * Asks the program to sign out of the account's home (`grok logout`,
   * best-effort, so Cursor forgets the sign-in where it can), then removes
   * the home, which removes the sign-in in any case.
   */
  async logout(account: AccountRef): Promise<LogoutOutcome> {
    const env = this.env();
    const program = this.program(env);
    const home = cursorAgentAccountHome(account.dir);
    if (program && hasCursorAgentTokenFile(home)) {
      await runQuietly(
        program,
        ["logout"],
        cursorAgentEnv(env, home, this.platform),
        home,
        this.logoutTimeoutMs,
      );
    }
    rmSync(home, { recursive: true, force: true });
    return { login: "signed-out" };
  }

  /** The program on this computer and the sign-in file's existence (never its contents) are the facts read here. */
  async health(account: AccountRef): Promise<CredentialHealth> {
    if (!this.installed()) {
      return { state: "degraded", reason: CLIENT_MISSING, detail: cursorAgentMissingText() };
    }
    if (!hasCursorAgentTokenFile(cursorAgentAccountHome(account.dir))) {
      return { state: "unsigned" };
    }
    return { state: "healthy", authType: "oauth" };
  }

  /** The program renews its own sign-in; the app has nothing to renew. */
  async renew(): Promise<RenewalOutcome> {
    return { outcome: "unsupported" };
  }

  async status(account: AccountRef): Promise<AccountStatus> {
    return statusFromHealth(await this.health(account));
  }

  binding(account: AccountRef): AccountBinding {
    return { via: "cursor-agent-folder", home: cursorAgentAccountHome(account.dir) };
  }
}

/** Runs the program once with its output unread, stopping it after `timeoutMs`. */
async function runQuietly(
  program: { command: string; args: readonly string[] },
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(program.command, [...program.args, ...args], {
      cwd,
      env,
      stdio: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => stopChild(child), timeoutMs);
    timer.unref?.();
    child.once("error", () => {
      clearTimeout(timer);
      resolve();
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Asks the program to end, and kills it when it has not within
 * `STOP_GRACE_MS`, so one that ignores the ask holds no sign-in, sign-in
 * lock or account removal past its deadline.
 */
function stopChild(child: ChildProcess): void {
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return;
  child.kill("SIGTERM");
  const hard = setTimeout(() => {
    if (running()) child.kill("SIGKILL");
  }, STOP_GRACE_MS);
  hard.unref?.();
}
