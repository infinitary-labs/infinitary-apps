import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { outputTail, type TerminalStepResult, type TerminalStepRun } from "@shared/terminalStep";
import { getWorkDisplay, type WorkDisplay } from "../helper/workDisplay";
import { hostEnv } from "../hostEnv";
import {
  FILL_COMMAND,
  FILL_LAUNCHER,
  FILL_ZDOTDIR,
  type FillerWords,
  posixFiller,
  zshStartup,
} from "./filler";
import { posixWrapper, powershellWrapper, readStatus, type WrapperWords } from "./wrapper";

/** The words the wrapper prints, from this computer's catalog. */
export function wrapperWords(
  run: Pick<TerminalStepRun, "title" | "folder" | "version">,
): WrapperWords {
  return {
    from: m.terminalStepFrom({ title: run.title }),
    ...(run.folder ? { folder: m.terminalStepFolder({ folder: run.folder }) } : {}),
    ...(run.version
      ? { version: m.terminalStepVersion({ version: run.version.slice(0, 12) }) }
      : {}),
    folderMissing: m.terminalStepFolderMissing(),
    folderVersion: m.terminalStepFolderVersion(),
    folderEdits: m.terminalStepFolderEdits(),
    command: m.terminalStepCommand(),
    press: m.terminalStepPress(),
    notRun: m.terminalStepNotRun(),
    exited: m.terminalStepExited(),
    close: m.terminalStepClose(),
  };
}

/** The words Fill in iTerm's window prints, from this computer's catalog. */
export function fillerWords(
  run: Pick<TerminalStepRun, "title" | "folder" | "version">,
): FillerWords {
  return { ...wrapperWords(run), filled: m.terminalStepFilled() };
}

/** iTerm's bundle id, which LaunchServices finds wherever iTerm is installed. */
export const ITERM_BUNDLE = "com.googlecode.iterm2";

/** A program and its arguments that open `file` in the person's own terminal. */
export type OpenCommand = { program: string; args: string[] };

/**
 * How each system opens the wrapper (docs/required-actions.md, "A step that
 * runs in your terminal"), through the system's own file opener or terminal,
 * never Apple Events or typed keys: a Mac hands the `.command` file to
 * LaunchServices, which opens it in the person's terminal for that kind of
 * file; Linux starts `$TERMINAL` or the first terminal it finds while a
 * display is there; a Windows PC opens PowerShell in Windows Terminal, or in
 * a console window of its own when Windows Terminal is missing. Undefined:
 * no terminal here (`terminalEnv` has already left out the work mode's own
 * display, where a terminal would wait unseen).
 */
export function openCommand(
  file: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  found: (program: string) => string | undefined,
): OpenCommand | undefined {
  if (platform === "darwin") return { program: "/usr/bin/open", args: [file] };
  if (platform === "win32") {
    // i18n-exempt: PowerShell arguments, not words
    const powershell = ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file];
    const terminal = found("wt.exe");
    if (terminal)
      return { program: terminal, args: ["-w", "new", "powershell.exe", ...powershell] };
    // Started detached, a console program gets a console window of its own.
    const shell = found("powershell.exe");
    return shell ? { program: shell, args: powershell } : undefined;
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return undefined;
  const own = env.TERMINAL?.trim();
  const candidates: [string, (program: string) => string[]][] = [
    ...(own ? [[own, () => ["-e", "/bin/sh", file]] as [string, (p: string) => string[]]] : []),
    ["x-terminal-emulator", () => ["-e", "/bin/sh", file]],
    ["gnome-terminal", () => ["--", "/bin/sh", file]],
    ["konsole", () => ["-e", "/bin/sh", file]],
    ["xfce4-terminal", () => ["-x", "/bin/sh", file]],
    ["kitty", () => ["/bin/sh", file]],
    ["alacritty", () => ["-e", "/bin/sh", file]],
    ["xterm", () => ["-e", "/bin/sh", file]],
  ];
  for (const [name, args] of candidates) {
    const program = found(name);
    if (program) return { program, args: args(program) };
  }
  return undefined;
}

/**
 * The environment a person's terminal opens with: the work mode's own
 * display and its key file are the app's, so a terminal never draws there;
 * it gets back the person's display and key file the work mode replaced,
 * and with none it has no X display.
 */
export function terminalEnv(env: NodeJS.ProcessEnv, work?: WorkDisplay): NodeJS.ProcessEnv {
  if (!work || env.DISPLAY !== work.display) return env;
  const { DISPLAY: _display, XAUTHORITY: _xauthority, ...rest } = env;
  return work.session.DISPLAY ? { ...rest, ...work.session } : rest;
}

/** The first `name` on PATH, or `name` itself when it is already a path to a program. */
export function onPath(env: NodeJS.ProcessEnv): (name: string) => string | undefined {
  return (name) => {
    if (name.includes("/") || name.includes("\\")) return existsSync(name) ? name : undefined;
    for (const folder of (env.PATH ?? env.Path ?? "").split(delimiter)) {
      if (!folder) continue;
      const path = join(folder, name);
      if (existsSync(path)) return path;
    }
    return undefined;
  };
}

export type OpenerOptions = {
  platform: NodeJS.Platform;
  /** A program standing in for the system's opener, called with the wrapper's path (journeys). */
  standIn?: string;
  /** How often the private folder is read for the result. */
  pollMs?: number;
  /** How long a run may wait for the person before its outcome is unknown. */
  waitMs?: number;
  /** How long iTerm may take to start Fill in iTerm's launcher (`START_MS`). */
  startMs?: number;
  signal?: AbortSignal;
};

const DAY_MS = 86_400_000;
/**
 * An iTerm that has not started Fill in iTerm's launcher by now never will:
 * it asks "OK to run" before it runs a file it was handed, and a person who
 * cancels leaves nothing that ends.
 */
const START_MS = 600_000;
/** How long a launch already under way has to name its process once its file is retired. */
const RETIRE_GRACE_MS = 5_000;

/**
 * Opens one step in the person's own terminal and waits for how it ended:
 * a fresh private folder holds the wrapper and, once the person acts, its
 * result; the folder goes once the result is read. Nothing here runs the
 * command: only the wrapper does, after the person's Return, or for Fill in
 * iTerm (`run.fill`), the person's own shell, when they press Return on it.
 */
export async function runInTerminal(
  run: TerminalStepRun,
  options: OpenerOptions,
): Promise<TerminalStepResult> {
  const env = terminalEnv(hostEnv(), getWorkDisplay());
  // Fill in iTerm is offered only for a Mac; any other computer has no iTerm to open.
  if (run.fill && options.platform !== "darwin") return { status: "no-terminal" };
  const dir = await mkdtemp(join(tmpdir(), "infinitary-step-"));
  try {
    await chmod(dir, 0o700);
    if (run.fill) {
      const file = await writeFiller(dir, run);
      const open = options.standIn
        ? { program: options.standIn, args: [file] }
        : { program: "/usr/bin/open", args: ["-b", ITERM_BUNDLE, file] };
      if (!(await started(open, env))) return { status: "no-terminal" };
      return await waitForResult(dir, options, file);
    }
    const windows = options.platform === "win32";
    const file = join(dir, windows ? "step.ps1" : "step.command");
    const input = {
      dir,
      command: run.command,
      ...(run.folder ? { folder: run.folder } : {}),
      ...(run.version ? { version: run.version } : {}),
      words: wrapperWords(run),
    };
    await writeFile(file, windows ? powershellWrapper(input) : posixWrapper(input), {
      mode: 0o700,
    });
    const open = options.standIn
      ? { program: options.standIn, args: [file] }
      : openCommand(file, options.platform, env, onPath(env));
    if (!open) return { status: "no-terminal" };
    if (!(await started(open, env))) return { status: "no-terminal" };
    return await waitForResult(dir, options);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Fill in iTerm's files in the private folder (docs/required-actions.md,
 * "Fill in iTerm"): the command as data, the zsh startup folder and the
 * launcher iTerm opens. Returns the launcher's path.
 */
async function writeFiller(dir: string, run: TerminalStepRun): Promise<string> {
  const input = {
    dir,
    command: run.command,
    ...(run.folder ? { folder: run.folder } : {}),
    ...(run.version ? { version: run.version } : {}),
    words: fillerWords(run),
  };
  const launcher = posixFiller(input);
  await writeFile(join(dir, FILL_COMMAND), run.command, { mode: 0o600 });
  const zdot = join(dir, FILL_ZDOTDIR);
  await mkdir(zdot, { mode: 0o700 });
  for (const [name, text] of Object.entries(zshStartup(input)))
    await writeFile(join(zdot, name), text, { mode: 0o600 });
  const file = join(dir, FILL_LAUNCHER);
  await writeFile(file, launcher, { mode: 0o700 });
  return file;
}

/**
 * Whether the opener started: a Mac's `open` and Windows' `start` end once
 * the terminal has the file, and say so by their exit; a Linux terminal
 * keeps running, so starting is all it can say.
 */
function started(open: OpenCommand, env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(open.program, open.args, {
      env,
      stdio: "ignore",
      detached: true,
      windowsHide: false,
    });
    let settled = false;
    const settle = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    child.once("error", () => settle(false));
    child.once("exit", (code) => settle(code === 0));
    child.once("spawn", () => {
      child.unref();
      // A terminal that keeps running has opened; one that ends at once says how by its exit.
      setTimeout(() => settle(child.exitCode === null || child.exitCode === 0), 2_000);
    });
  });
}

/**
 * Reads the private folder until the file the terminal was handed says how
 * it ended. Fill in iTerm's launcher (`retire`), which iTerm starts only
 * after its own "OK to run", is retired by a rename when it has not started
 * within `startMs`, so a late OK finds nothing to run; a start already
 * under way names its process within a moment and is waited for as usual.
 * Run in Terminal's file waits for its start as long as for its result.
 */
async function waitForResult(
  dir: string,
  options: OpenerOptions,
  retire?: string,
): Promise<TerminalStepResult> {
  const deadline = Date.now() + (options.waitMs ?? DAY_MS);
  const poll = options.pollMs ?? 1_000;
  const startBy = Date.now() + (options.startMs ?? START_MS);
  let retired: number | undefined;
  while (Date.now() < deadline && !options.signal?.aborted) {
    const result = await readResult(dir);
    if (result) return result;
    if (!existsSync(join(dir, "pid"))) {
      if (retire && retired === undefined && Date.now() >= startBy) {
        await rename(retire, `${retire}.retired`).catch(() => undefined);
        retired = Date.now();
      } else if (retired !== undefined && Date.now() >= retired + RETIRE_GRACE_MS)
        return (await readResult(dir)) ?? { status: "not-run", reason: "closed" };
    }
    if (await ended(dir)) {
      // The wrapper may have written its word just before it ended.
      const late = await readResult(dir);
      if (late) return late;
      return existsSync(join(dir, "running"))
        ? { status: "unknown" }
        : { status: "not-run", reason: "closed" };
    }
    await new Promise((resolve) => setTimeout(resolve, poll));
  }
  return { status: "unknown" };
}

/** What the wrapper wrote to `status`, or undefined before it wrote anything. */
async function readResult(dir: string): Promise<TerminalStepResult | undefined> {
  const text = await readFile(join(dir, "status"), "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const status = readStatus(text);
  if (!status || status.status === "unknown") return { status: "unknown" };
  if (status.status === "not-run")
    return {
      status: "not-run",
      reason: status.reason as Extract<TerminalStepResult, { status: "not-run" }>["reason"],
      ...(status.head ? { head: status.head } : {}),
    };
  const output = await readFile(join(dir, "output"), "utf8").catch(() => "");
  return { status: "ran", exit: status.exit, output: outputTail(output) };
}

/**
 * Whether the wrapper's own process, named in `pid`, has ended: a terminal
 * killed, or a window closed with no hang-up signal, writes no word of its
 * own. False while the wrapper has not started yet.
 */
async function ended(dir: string): Promise<boolean> {
  const text = await readFile(join(dir, "pid"), "utf8").catch(() => undefined);
  const pid = text === undefined ? Number.NaN : Number(text.trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM: the process is there but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
