import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, isAbsolute, join, relative, sep } from "node:path";
import { isRecord } from "../acp/acpConnection";
import { shellWord } from "../devices/shellWord";
import { isExecutable } from "./grokExecutable";

/**
 * A Cursor account's own folder for the Grok Build program
 * (docs/cursor-agent-client.md, "The account's folder"): the program runs
 * with this folder as its own folder (`GROK_HOME`), and as its home (`HOME`)
 * on macOS and Linux, so it reads none of the person's own rules,
 * skills, hooks, plugins or MCP servers, which it otherwise gathers from
 * its own folder and from Claude's and Cursor's beside it. Its sign-in
 * lands here too (`.grok/auth.json`), and only the program reads it: the app
 * asks only whether that file exists.
 *
 * The app writes the folder's config at every start: the program checks for
 * no updates of its own, signs in only through Cursor's page, keeps no
 * memory between conversations, hides the skills it ships and caches in
 * its folder, and gathers nothing from Claude's, Cursor's or Codex's
 * folders. A crewmate's session also writes the shell the program runs its
 * commands in (`ensureCursorAgentShell`), which gives each command the
 * person's real home, so git and ssh read the person's own settings.
 *
 * Before a conversation opens, the session asks the program what it would
 * load (`grok inspect --json`, `checkIsolation`) and refuses to start when
 * anything comes from outside the task's working copy.
 */

/** The folder inside an account's vault folder the program runs in as its home. */
const HOME_FOLDER = "home";

/** The program's own folder inside that home, its `GROK_HOME`. */
const GROK_FOLDER = ".grok";

/** The file the program keeps its sign-in in, inside its own folder. */
const TOKEN_FILE = "auth.json";

/** The program's config, inside its own folder. */
const CONFIG_FILE = "config.toml";

/**
 * Where the program caches the skills it ships, inside its own folder. It
 * fills this during a session, so a later session's isolation check would
 * find skills the app did not give it; the config hides them.
 */
const BUNDLED_SKILLS = join("bundled", "skills");

/**
 * The folders inside an account's home holding the shell the program runs
 * a crewmate's commands in; the program looks for nothing of its own there.
 */
const APP_FOLDER = ".infinitary";
const SHELL_FOLDER = join(APP_FOLDER, "shell");

/** How long the program may take to say what it would load. */
export const ISOLATION_CHECK_MS = 30_000;

/** The most of the program's answer to `inspect` read; a longer one is no answer. */
const INSPECT_LIMIT_BYTES = 4 * 1024 * 1024;

/** The home folder the program runs in for an account, inside the account's vault folder. */
export function cursorAgentAccountHome(accountDir: string): string {
  return join(accountDir, HOME_FOLDER);
}

/** The file the program keeps its sign-in in, in an account's home. */
export function cursorAgentTokenFile(home: string): string {
  return join(home, GROK_FOLDER, TOKEN_FILE);
}

/** The program's config in an account's home, which the app writes at every start. */
export function cursorAgentConfigFile(home: string): string {
  return join(home, GROK_FOLDER, CONFIG_FILE);
}

/** Whether the program saved a sign-in in an account's home: the file's existence alone, never its contents. */
export function hasCursorAgentTokenFile(home: string): boolean {
  return existsSync(cursorAgentTokenFile(home));
}

/** Creates an account's home and the program's folder in it (mode 0700) and writes the program's config. */
export function ensureCursorAgentHome(home: string): void {
  const grokHome = join(home, GROK_FOLDER);
  mkdirSync(grokHome, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  chmodSync(grokHome, 0o700);
  const config = cursorAgentConfigFile(home);
  writeFileSync(config, cursorAgentConfig(grokHome), { mode: 0o600 });
  // An existing file keeps its mode through a write.
  chmodSync(config, 0o600);
}

/**
 * Writes the shell the program runs a crewmate's commands in, in an
 * account's home, and gives back its path, to name as the program's
 * `SHELL`: a script named as the shell it starts, which gives each command
 * the person's home and the shell (`personCommandShell`) the program would
 * have picked by its own rule, then starts that shell with the program's
 * arguments. The program gives every command its own home and reads no
 * home from its config, so only the shell itself can give the person's
 * back. Undefined, writing nothing, when the person has no home or no zsh
 * or bash, where commands keep the account's home, and on Windows, where
 * the program runs in the person's own profile, which commands inherit.
 *
 * It is written only in folders of the app's own in the account's home:
 * anything but a folder where one goes, a link included, and a folder
 * where the script goes, refuse the session and stay as they were, never
 * followed or removed. The script is written beside its name, then
 * renamed over it, so a script or a link already there is replaced by its
 * name, never written through. Sessions on one account start at once, so
 * each finds a whole script there at any moment.
 */
export function ensureCursorAgentShell(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const runs = personCommandShell(env, platform);
  if (!runs || !env.HOME) return undefined;
  ownFolder(join(home, APP_FOLDER));
  ownFolder(join(home, SHELL_FOLDER));
  const path = join(home, SHELL_FOLDER, basename(runs));
  const staged = `${path}.${randomUUID()}`;
  try {
    writeFileSync(staged, shellScript(env.HOME, runs), { mode: 0o700, flag: "wx" });
    chmodSync(staged, 0o700);
    // A rename replaces a file or a link by its name, and refuses a folder.
    renameSync(staged, path);
  } finally {
    rmSync(staged, { force: true });
  }
  return path;
}

/**
 * A folder at `path`, made where nothing stands; anything else there, a
 * link included, refuses as it stands, never followed or removed.
 */
function ownFolder(path: string): void {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (caught) {
    // A folder already there was made by an earlier start or another session on the account.
    if ((caught as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(path).isDirectory()) {
      throw caught;
    }
  }
}

/**
 * The shell Grok Build runs commands in on macOS and Linux: the person's
 * `SHELL` when it is zsh or bash, else zsh, then bash, from `PATH`. It
 * takes a `SHELL` by its name alone, so the account's shell is named as
 * the shell it starts; a `SHELL` that is no program is passed over, so the
 * account's shell starts one that runs. Undefined on Windows and when
 * neither is found.
 */
export function personCommandShell(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  if (platform === "win32") return undefined;
  const own = env.SHELL;
  if (own && isAbsolute(own) && SHELLS.includes(basename(own)) && isExecutable(own)) return own;
  const folders = (env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
  for (const name of SHELLS) {
    for (const folder of folders) {
      const path = join(folder, name);
      if (isExecutable(path)) return path;
    }
  }
  return undefined;
}

/** The shells Grok Build takes from `SHELL`, in the order it looks for them on `PATH`. */
const SHELLS = ["zsh", "bash"];

/** The account's shell script: the person's home and shell, then theirs started with the same arguments. */
function shellScript(personHome: string, runs: string): string {
  // i18n-exempt: a shell script the program runs, read by no person
  return [
    "#!/bin/sh",
    "# Written by Infinitary at every start of a crewmate on this Cursor account.",
    `HOME=${shellWord(personHome)}`,
    "export HOME",
    `SHELL=${shellWord(runs)}`,
    "export SHELL",
    `exec ${shellWord(runs)} "$@"`,
    "",
  ].join("\n");
}

/**
 * The tool classes the program asks before every call of, whatever its
 * built-in list of read-only commands or an allow rule in the working copy
 * would let run, so the action gate answers each one (docs/action-gate.md,
 * "Cursor"): an `ask` rule outranks every `allow` rule, wherever it is
 * written. Reads and searches are left to run, as the gate's first step
 * passes them; so is the program's own tool search, which the agent needs
 * before it can reach the app's tools.
 */
const ASKED_TOOLS = ["bash", "edit", "mcp", "webfetch"] as const;

/** The program's config for an account's folder, whose own folder (its `GROK_HOME`) is `grokHome`. */
export function cursorAgentConfig(grokHome: string): string {
  const off = (keys: readonly string[]) => keys.map((key) => `${key} = false`);
  const surfaces = ["agents", "hooks", "mcps", "rules", "skills"] as const;
  // i18n-exempt: the program's config file, read by the program
  return [
    "# Written by Infinitary at every start of this Cursor account's program.",
    "[cli]",
    "auto_update = false",
    "",
    "[ui]",
    "remember_tool_approvals = false",
    "",
    "[permission]",
    "rules = [",
    ...ASKED_TOOLS.map((tool) => `  { action = "ask", tool = "${tool}" },`),
    "]",
    "",
    "[auth]",
    "force_cursor_sign_in = true",
    "",
    "[memory]",
    "enabled = false",
    "",
    "[skills]",
    `ignore = [${tomlString(join(grokHome, BUNDLED_SKILLS))}]`,
    "",
    "[compat.claude]",
    ...off(surfaces),
    "",
    "[compat.cursor]",
    ...off(surfaces),
    "",
    "[compat.codex]",
    ...off(["hooks", "skills"]),
    "",
  ].join("\n");
}

/**
 * The environment the program runs in for an account: the host's, with the
 * account's folder as the program's own folder, its updater off, and every
 * variable of the program's own (`GROK_`), xAI's (`XAI_`) and Cursor's
 * (`CURSOR_`) left out, since one could point the program at the person's
 * own config, sign-in or key. On macOS and Linux the account's home is the
 * program's `HOME` too, and a crewmate's session names the account's shell
 * beside it (`ensureCursorAgentShell`), which gives commands the person's
 * home back. Windows has no such shell, so there the program keeps the
 * person's `HOME` and `USERPROFILE`, which its commands then inherit, and
 * the isolation check alone keeps the person's own rules, skills, hooks
 * and servers out (`checkIsolation`).
 */
export function cursorAgentEnv(
  env: NodeJS.ProcessEnv,
  home: string,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (/^(GROK_|XAI_|CURSOR_)/i.test(name)) continue;
    out[name] = value;
  }
  if (platform !== "win32") out.HOME = home;
  out.GROK_HOME = join(home, GROK_FOLDER);
  out.GROK_DISABLE_AUTOUPDATER = "1";
  return out;
}

/** The lists of a `grok inspect --json` report the isolation check reads. */
const INSPECTED_LISTS = [
  "projectInstructions",
  "skills",
  "agents",
  "hooks",
  "plugins",
  "mcpServers",
  "lspServers",
] as const;

/**
 * What a report's lists hold, each entry by its label alone (`entryLabel`),
 * so a check that keeps it keeps nothing else the program reported.
 */
export type InspectedLists = Record<(typeof INSPECTED_LISTS)[number], string[]>;

/** What the program said it would load, as the isolation check reads it. */
export type IsolationCheck =
  | { outcome: "isolated"; lists: InspectedLists }
  | { outcome: "found"; found: string[]; lists: InspectedLists }
  | { outcome: "unchecked"; why: string };

/**
 * Asks the program what it would load in `cwd` with `env`
 * (`grok inspect --json`), and reads the answer (`loadedFromOutside`).
 * A program that answers nothing readable in time is `unchecked`, which
 * the session refuses as it refuses a found load.
 */
export async function checkIsolation(input: {
  program: { command: string; args: readonly string[] };
  env: NodeJS.ProcessEnv;
  cwd: string;
  waitMs?: number;
  /** The session's own end, which ends the check at once. */
  signal?: AbortSignal;
}): Promise<IsolationCheck> {
  // i18n-exempt: log words for developers, carried in an unchecked outcome
  const ended = "the session ended before inspect answered";
  if (input.signal?.aborted) return { outcome: "unchecked", why: ended };
  const answer = await new Promise<{ code: number | null; stdout: string; error?: string }>(
    (resolve) => {
      const child = spawn(input.program.command, [...input.program.args, "inspect", "--json"], {
        cwd: input.cwd,
        env: input.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let settled = false;
      // A killed program's pipes can stay open in a process it started, so
      // the deadline and the size limit answer at once and close the pipes
      // instead of waiting for them to end.
      const settle = (result: { code: number | null; stdout: string; error?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", end);
        resolve(result);
      };
      const retire = (error: string) => {
        child.kill("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        settle({ code: null, stdout: "", error });
      };
      const timer = setTimeout(
        // i18n-exempt: log words for developers, carried in an unchecked outcome
        () => retire("inspect gave no answer in time"),
        input.waitMs ?? ISOLATION_CHECK_MS,
      );
      timer.unref?.();
      const end = () => retire(ended);
      input.signal?.addEventListener("abort", end, { once: true });
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (settled) return;
        stdout += chunk;
        // i18n-exempt: log words for developers, carried in an unchecked outcome
        if (stdout.length > INSPECT_LIMIT_BYTES) retire("inspect answered past its size limit");
      });
      child.stderr?.resume();
      child.once("error", (error) => settle({ code: null, stdout: "", error: error.message }));
      child.once("close", (code) => settle({ code, stdout }));
    },
  );
  // i18n-exempt: log words for developers, carried in an unchecked outcome
  if (answer.error) return { outcome: "unchecked", why: answer.error };
  // i18n-exempt: log words for developers, carried in an unchecked outcome
  if (answer.code !== 0) return { outcome: "unchecked", why: `inspect exited ${answer.code}` };
  let report: unknown;
  try {
    report = JSON.parse(answer.stdout);
  } catch {
    // i18n-exempt: log words for developers, carried in an unchecked outcome
    return { outcome: "unchecked", why: "inspect answered no JSON" };
  }
  const found = loadedFromOutside(report, input.cwd);
  const lists = inspectedLists(report);
  // i18n-exempt: log words for developers, carried in an unchecked outcome
  if (!found || !lists) return { outcome: "unchecked", why: "inspect answered another shape" };
  return found.length > 0 ? { outcome: "found", found, lists } : { outcome: "isolated", lists };
}

/** Each list of a report by its entries' labels, or undefined when the report lacks one. */
export function inspectedLists(report: unknown): InspectedLists | undefined {
  if (!isRecord(report)) return undefined;
  for (const name of INSPECTED_LISTS) if (!Array.isArray(report[name])) return undefined;
  return Object.fromEntries(
    INSPECTED_LISTS.map((name) => [
      name,
      (report[name] as unknown[]).map((entry, index) => entryLabel(entry, name, index)),
    ]),
  ) as InspectedLists;
}

/**
 * What a `grok inspect --json` report says the program would load from
 * outside the working copy `cwd`, each by its label (`entryLabel`): any
 * instruction file or skill outside it, any agent but the program's own,
 * and any hook, plugin, MCP server or language server at all. A file is
 * inside only when its real path, links followed, lies in the working
 * copy's real path, so a link in the working copy to a file elsewhere, or
 * a file that cannot be found, counts as outside. Undefined when the
 * report lacks one of those lists, so a program that changed its answer
 * is never read as loading nothing.
 */
export function loadedFromOutside(report: unknown, cwd: string): string[] | undefined {
  if (!isRecord(report)) return undefined;
  for (const name of INSPECTED_LISTS) if (!Array.isArray(report[name])) return undefined;
  const folder = realPath(cwd);
  const inside: Record<(typeof INSPECTED_LISTS)[number], (entry: unknown) => boolean> = {
    projectInstructions: (entry) => isInside(pathOf(entry), folder),
    skills: (entry) => isBuiltin(entry) || isInside(pathOf(entry), folder),
    agents: isBuiltin,
    hooks: () => false,
    plugins: () => false,
    mcpServers: () => false,
    lspServers: () => false,
  };
  const found: string[] = [];
  for (const name of INSPECTED_LISTS) {
    (report[name] as unknown[]).forEach((entry, index) => {
      if (inside[name](entry)) return;
      const label = entryLabel(entry, name, index);
      if (!found.includes(label)) found.push(label);
    });
  }
  return found;
}

/** An entry's file: its own `path`, else its source's. */
function pathOf(entry: unknown): string | undefined {
  if (!isRecord(entry)) return undefined;
  if (typeof entry.path === "string") return entry.path;
  const source = isRecord(entry.source) ? entry.source : undefined;
  return typeof source?.path === "string" ? source.path : undefined;
}

function isBuiltin(entry: unknown): boolean {
  return isRecord(entry) && isRecord(entry.source) && entry.source.type === "builtin";
}

/**
 * An entry of the program's report as a refusal or a kept check names it:
 * its file, else its name in quotes, else its place in the report, such as
 * `hooks[0]`. Nothing else of it is read, since an entry can carry a
 * command, its environment or a key.
 */
export function entryLabel(entry: unknown, list: string, index: number): string {
  const path = pathOf(entry);
  if (path) return path;
  if (isRecord(entry) && typeof entry.name === "string") return `“${entry.name}”`;
  return `${list}[${index}]`;
}

/** Whether `path`, links followed, lies inside `folder` (already a real path). */
function isInside(path: string | undefined, folder: string | undefined): boolean {
  if (!path || !folder) return false;
  const real = realPath(path);
  if (!real) return false;
  const rel = relative(folder, real);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** A path with every link followed, or undefined when it cannot be found. */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** A TOML basic string: JSON's escapes are TOML's for every character a path holds. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}
