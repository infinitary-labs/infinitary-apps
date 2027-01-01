import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  buildWindowsCommandLine,
  buildWindowsEnvBlock,
  quoteWindowsArg,
  type WindowsHiddenProcess,
  type WindowsHiddenSpawnOptions,
  winSpawnError,
  winSpawnErrorCode,
} from "../placed/windowsHiddenSpawn";
import { ClaudeClientExit, claudeClientSpawn } from "./claudeClientProcess";

/** A child the system answered with an error event, started (with a pid) or not. */
function failedChild(code: string | undefined, pid?: number): ChildProcess {
  const child = new EventEmitter() as unknown as ChildProcess & { pid: number | undefined };
  child.pid = pid;
  const error = Object.assign(new Error(`spawn /opt/claude ${code ?? ""}`), { code });
  queueMicrotask(() => child.emit("error", error));
  return child;
}

async function shortageAfter(child: ChildProcess): Promise<string | undefined> {
  const exit = new ClaudeClientExit();
  exit.watch(child);
  await exit.running();
  return exit.startShortage();
}

describe("a Claude client the system refused to start", () => {
  it.each(["EAGAIN", "ENOMEM", "EMFILE", "ENFILE"])(
    "names %s as a passing shortage",
    async (code) => {
      expect(await shortageAfter(failedChild(code))).toBe(code);
    },
  );

  it.each(["ENOENT", "EACCES", undefined])("names no shortage for %s", async (code) => {
    expect(await shortageAfter(failedChild(code))).toBeUndefined();
  });

  it("names no shortage for an error of a client that did start", async () => {
    const exit = new ClaudeClientExit();
    const child = failedChild("EAGAIN", 4242);
    exit.watch(child);
    await new Promise((resolve) => child.once("error", resolve));
    expect(exit.startShortage()).toBeUndefined();
  });
});

function fakeProcess(pid?: number): WindowsHiddenProcess {
  const emitter = new EventEmitter();
  return Object.defineProperties(emitter, {
    pid: { get: () => pid, enumerable: true },
    stdin: { value: new PassThrough() as Writable, enumerable: true },
    stdout: { value: new PassThrough() as Readable, enumerable: true },
    stderr: { value: new PassThrough() as Readable, enumerable: true },
    killed: { get: () => false, enumerable: true },
    exitCode: { get: () => null, enumerable: true },
    signalCode: { get: () => null, enumerable: true },
    kill: { value: () => true, enumerable: true },
  }) as WindowsHiddenProcess;
}

describe("claudeClientSpawn on Windows with lead", () => {
  it("starts the client directly through windowsSpawn and never spawns process.execPath", () => {
    const calls: WindowsHiddenSpawnOptions[] = [];
    const led: number[] = [];
    let released = false;
    const child = fakeProcess(4242);
    const spawnClient = claudeClientSpawn({
      platform: "win32",
      lead: (pid) => {
        led.push(pid);
        return () => {
          released = true;
        };
      },
      windowsSpawn: (options) => {
        calls.push(options);
        options.onSpawn?.(4242);
        return child;
      },
    });

    const spawned = spawnClient({
      command: "C:\\Users\\example\\.local\\bin\\claude.exe",
      args: ["--output-format", "stream-json"],
      cwd: "C:\\work",
      env: { PATH: "C:\\Windows\\System32" },
      signal: new AbortController().signal,
    });

    expect(spawned).toBe(child);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("C:\\Users\\example\\.local\\bin\\claude.exe");
    expect(calls[0]?.command).not.toBe(process.execPath);
    expect(calls[0]?.args).toEqual(["--output-format", "stream-json"]);
    expect(led).toEqual([4242]);
    expect(released).toBe(false);
    child.emit("exit", 0, null);
    expect(released).toBe(true);
  });

  it("reports a Windows shortage error code to ClaudeClientExit and keeps ENOENT out of shortages", async () => {
    const shortageExit = new ClaudeClientExit();
    const spawnShortage = claudeClientSpawn({
      platform: "win32",
      exit: shortageExit,
      lead: () => undefined,
      windowsSpawn: (options) => {
        const proc = fakeProcess(undefined);
        process.nextTick(() => proc.emit("error", winSpawnError(8, options.command)));
        return proc;
      },
    });
    const shortageChild = spawnShortage({
      command: "claude.exe",
      args: [],
      cwd: "C:\\work",
      env: {},
      signal: new AbortController().signal,
    });
    const shortageErr = await new Promise<NodeJS.ErrnoException>((resolve) =>
      shortageChild.once("error", (err) => resolve(err as NodeJS.ErrnoException)),
    );
    await shortageExit.running();
    expect(shortageErr.code).toBe("ENOMEM");
    expect(shortageExit.startShortage()).toBe("ENOMEM");

    const missingExit = new ClaudeClientExit();
    const spawnMissing = claudeClientSpawn({
      platform: "win32",
      exit: missingExit,
      lead: () => undefined,
      windowsSpawn: (options) => {
        const proc = fakeProcess(undefined);
        process.nextTick(() => proc.emit("error", winSpawnError(2, options.command)));
        return proc;
      },
    });
    const missingChild = spawnMissing({
      command: "C:\\no-such-dir\\claude.exe",
      args: [],
      cwd: "C:\\work",
      env: {},
      signal: new AbortController().signal,
    });
    const missingErr = await new Promise<NodeJS.ErrnoException>((resolve) =>
      missingChild.once("error", (err) => resolve(err as NodeJS.ErrnoException)),
    );
    await missingExit.running();
    expect(missingErr.code).toBe("ENOENT");
    expect(missingExit.startShortage()).toBeUndefined();
  });
});

describe("windowsHiddenSpawn helpers", () => {
  it("maps Win32 spawn errors to POSIX codes", () => {
    expect(winSpawnErrorCode(2)).toBe("ENOENT");
    expect(winSpawnErrorCode(3)).toBe("ENOENT");
    expect(winSpawnErrorCode(4)).toBe("EMFILE");
    expect(winSpawnErrorCode(5)).toBe("EACCES");
    expect(winSpawnErrorCode(8)).toBe("ENOMEM");
    expect(winSpawnErrorCode(1450)).toBe("EAGAIN");
  });

  it("quotes Windows command-line arguments and deduplicates Path/PATH case-insensitively", () => {
    expect(quoteWindowsArg("plain")).toBe("plain");
    expect(quoteWindowsArg("")).toBe('""');
    expect(quoteWindowsArg('a "b" c\\')).toBe('"a \\"b\\" c\\\\"');
    const cmd = buildWindowsCommandLine("C:\\Program Files\\claude.exe", ["--flag", "a b"]);
    expect(cmd.toString("utf16le")).toBe('"C:\\Program Files\\claude.exe" --flag "a b"\0');

    const pathSecond = buildWindowsEnvBlock({
      Path: "C:\\OldDesktop",
      PATH: "C:\\TaskBin;C:\\New",
      Z_VAR: "2",
      a_var: "1",
      SKIP: undefined,
    });
    expect(pathSecond?.toString("utf16le")).toBe("a_var=1\0PATH=C:\\TaskBin;C:\\New\0Z_VAR=2\0\0");

    const pathFirst = buildWindowsEnvBlock({
      PATH: "C:\\TaskBin;C:\\New",
      Path: "C:\\OldDesktop",
    });
    expect(pathFirst?.toString("utf16le")).toBe("PATH=C:\\TaskBin;C:\\New\0\0");

    const otherCase = buildWindowsEnvBlock({
      Foo: "later",
      FOO: "first",
    });
    expect(otherCase?.toString("utf16le")).toBe("FOO=first\0\0");
  });
});
