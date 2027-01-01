import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";
import { PassThrough, type Readable, type Writable } from "node:stream";
import koffi from "koffi";

/**
 * Starts a Windows process directly via `CreateProcessW` with
 * `CREATE_NO_WINDOW | CREATE_SUSPENDED`, without libuv's `uv_global_job_handle_`
 * and without `DETACHED_PROCESS`.
 *
 * Why: `node:child_process.spawn` on Windows either puts a child in libuv's
 * global job (which prevents joining the crew job once it holds a task shell)
 * or, with `detached: true`, passes `DETACHED_PROCESS` (which causes Windows to
 * ignore `CREATE_NO_WINDOW`, leaving the child with no console so console
 * helpers it starts flash visible terminal windows). Starting directly with
 * `CREATE_NO_WINDOW | CREATE_SUSPENDED` gives the process a hidden console,
 * keeps it outside libuv's global job, lets `onSpawn` assign it to the crew,
 * task, and `endWithApp` jobs before its first instruction runs, and works in
 * packaged Electron builds where `runAsNode` is disabled.
 */

const PIPE_ACCESS_DUPLEX = 0x0000_0003;
const PIPE_TYPE_BYTE = 0x0000_0000;
const PIPE_WAIT = 0x0000_0000;
const PIPE_BUFFER_BYTES = 65_536;
const HANDLE_FLAG_INHERIT = 0x0000_0001;
const STARTF_USESTDHANDLES = 0x0000_0100;
const CREATE_SUSPENDED = 0x0000_0004;
const CREATE_UNICODE_ENVIRONMENT = 0x0000_0400;
const CREATE_NO_WINDOW = 0x0800_0000;
const STILL_ACTIVE = 259;
const INVALID_HANDLE = -1n;

const SECURITY_ATTRIBUTES_BYTES = 24;
const STARTUPINFOW_BYTES = 104;
const PROCESS_INFORMATION_BYTES = 24;
const EXIT_POLL_MS = 25;

let pipeSeq = 0;

/** Maps a Win32 `GetLastError()` code from `CreateProcessW` to a Node `ErrnoException.code`. */
export function winSpawnErrorCode(winError: number): string {
  switch (winError) {
    case 2: // ERROR_FILE_NOT_FOUND
    case 3: // ERROR_PATH_NOT_FOUND
      return "ENOENT";
    case 4: // ERROR_TOO_MANY_OPEN_FILES
      return "EMFILE";
    case 5: // ERROR_ACCESS_DENIED
      return "EACCES";
    case 8: // ERROR_NOT_ENOUGH_MEMORY
    case 14: // ERROR_OUTOFMEMORY
    case 1455: // ERROR_COMMITMENT_LIMIT
      return "ENOMEM";
    case 1450: // ERROR_NO_SYSTEM_RESOURCES
    case 1816: // ERROR_NOT_ENOUGH_QUOTA
      return "EAGAIN";
    case 193: // ERROR_BAD_EXE_FORMAT
      return "ENOEXEC";
    default:
      return "UNKNOWN";
  }
}

/** Builds a Node-shaped `ErrnoException` for a failed `CreateProcessW` call. */
export function winSpawnError(winError: number, command: string): NodeJS.ErrnoException {
  const code = winSpawnErrorCode(winError);
  // i18n-exempt: system spawn error message for logs and ClaudeClientExit
  const err = new Error(
    `spawn ${command} ${code} (win32 error ${winError})`,
  ) as NodeJS.ErrnoException;
  err.code = code;
  err.errno = -winError;
  err.syscall = "spawn";
  err.path = command;
  return err;
}

/** Quotes one argument following Microsoft's `CommandLineToArgvW` rules. */
export function quoteWindowsArg(arg: string): string {
  if (arg.length > 0 && !/[\s"]/.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === "\\") {
      backslashes++;
    } else if (ch === '"') {
      out += `${"\\".repeat(backslashes * 2 + 1)}"`;
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += "\\".repeat(backslashes);
        backslashes = 0;
      }
      out += ch;
    }
  }
  if (backslashes > 0) out += "\\".repeat(backslashes * 2);
  return `${out}"`;
}

/** Builds a null-terminated UTF-16LE command line buffer for `CreateProcessW`. */
export function buildWindowsCommandLine(command: string, args: readonly string[]): Buffer {
  const line = [command, ...args].map(quoteWindowsArg).join(" ");
  return Buffer.from(`${line}\0`, "utf16le");
}

/**
 * Builds a sorted UTF-16LE `KEY=VALUE\0...\0\0` environment block for
 * `CreateProcessW`, matching Node's `child_process.spawn` on Windows: sort
 * defined keys with default code-unit order and keep the first entry per
 * case-insensitive name (so `PATH` beats `Path` and `FOO` beats `Foo`), then
 * sort the surviving entries case-insensitively as `CREATE_UNICODE_ENVIRONMENT`
 * expects.
 */
export function buildWindowsEnvBlock(env: NodeJS.ProcessEnv | undefined): Buffer | null {
  if (!env) return null;
  const sorted = Object.entries(env)
    .filter((pair): pair is [string, string] => pair[1] !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const deduped = new Map<string, [string, string]>();
  for (const entry of sorted) {
    const upper = entry[0].toUpperCase();
    if (!deduped.has(upper)) deduped.set(upper, entry);
  }
  const entries = [...deduped.values()].sort(([a], [b]) =>
    a.toUpperCase() < b.toUpperCase() ? -1 : a.toUpperCase() > b.toUpperCase() ? 1 : 0,
  );
  const block =
    entries.length > 0 ? `${entries.map(([k, v]) => `${k}=${v}`).join("\0")}\0\0` : "\0\0";
  return Buffer.from(block, "utf16le");
}

type Kernel32 = {
  createNamedPipe: (
    name: string,
    openMode: number,
    pipeMode: number,
    maxInstances: number,
    outBuf: number,
    inBuf: number,
    timeout: number,
    sa: Buffer,
  ) => unknown;
  createProcess: (
    appName: string | null,
    cmdLine: Buffer,
    procAttrs: null,
    threadAttrs: null,
    inheritHandles: number,
    creationFlags: number,
    env: Buffer | null,
    cwd: string | null,
    startupInfo: Buffer,
    procInfo: Buffer,
  ) => number;
  getLastError: () => number;
  resumeThread: (thread: unknown) => number;
  terminateProcess: (proc: unknown, exitCode: number) => number;
  getExitCodeProcess: (proc: unknown, code: Buffer) => number;
  closeHandle: (handle: unknown) => number;
  setHandleInformation: (handle: unknown, mask: number, flags: number) => number;
};

let cachedKernel32: Kernel32 | undefined;

function kernel32(): Kernel32 {
  if (cachedKernel32) return cachedKernel32;
  const lib = koffi.load("kernel32.dll");
  cachedKernel32 = {
    // i18n-exempt: Win32 C declarations for koffi
    createNamedPipe: lib.func(
      "void* __stdcall CreateNamedPipeW(const str16, uint32, uint32, uint32, uint32, uint32, uint32, void*)",
    ),
    // i18n-exempt: Win32 C declarations for koffi
    createProcess: lib.func(
      "int __stdcall CreateProcessW(const str16, void*, void*, void*, int, uint32, void*, const str16, void*, void*)",
    ),
    // i18n-exempt: Win32 C declarations for koffi
    getLastError: lib.func("uint32 __stdcall GetLastError()"),
    // i18n-exempt: Win32 C declarations for koffi
    resumeThread: lib.func("uint32 __stdcall ResumeThread(void*)"),
    // i18n-exempt: Win32 C declarations for koffi
    terminateProcess: lib.func("int __stdcall TerminateProcess(void*, uint32)"),
    // i18n-exempt: Win32 C declarations for koffi
    getExitCodeProcess: lib.func("int __stdcall GetExitCodeProcess(void*, uint32*)"),
    // i18n-exempt: Win32 C declarations for koffi
    closeHandle: lib.func("int __stdcall CloseHandle(void*)"),
    // i18n-exempt: Win32 C declarations for koffi
    setHandleInformation: lib.func("int __stdcall SetHandleInformation(void*, uint32, uint32)"),
  };
  return cachedKernel32;
}

function handleAddress(handle: unknown): bigint {
  if (!handle) return 0n;
  return BigInt(koffi.address(handle));
}

function isValidHandle(handle: unknown): boolean {
  const addr = handleAddress(handle);
  return addr !== 0n && addr !== INVALID_HANDLE && addr !== 0xffff_ffff_ffff_ffffn;
}

export interface WindowsHiddenProcess extends EventEmitter {
  readonly pid: number | undefined;
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly killed: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export type WindowsHiddenSpawnOptions = {
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Runs synchronously after `CreateProcessW` while the new process is suspended. */
  onSpawn?: (pid: number) => void;
  /** Tests only: override named-pipe socket connection. */
  connectPipe?: (name: string) => Socket;
};

/**
 * Starts `options.command` on Windows with a hidden console (`CREATE_NO_WINDOW`)
 * outside libuv's global job, invoking `onSpawn(pid)` before resuming it.
 */
export function spawnWindowsHidden(options: WindowsHiddenSpawnOptions): WindowsHiddenProcess {
  const k32 = kernel32();
  const emitter = new EventEmitter();

  const fail = (winErr: number): WindowsHiddenProcess => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdin.end();
    stdout.end();
    stderr.end();
    const proc = Object.assign(emitter, {
      pid: undefined as number | undefined,
      stdin: stdin as Writable,
      stdout: stdout as Readable,
      stderr: stderr as Readable,
      killed: false,
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      kill: () => false,
    });
    const err = winSpawnError(winErr, options.command);
    process.nextTick(() => proc.emit("error", err));
    return proc;
  };

  const sa = Buffer.alloc(SECURITY_ATTRIBUTES_BYTES);
  sa.writeUInt32LE(SECURITY_ATTRIBUTES_BYTES, 0);
  sa.writeInt32LE(1, 16); // bInheritHandle = TRUE

  const base = `\\\\.\\pipe\\infinitary-claude-${process.pid}-${++pipeSeq}-${randomUUID()}`;
  const inName = `${base}-in`;
  const outName = `${base}-out`;
  const errName = `${base}-err`;

  const makePipe = (name: string) =>
    k32.createNamedPipe(
      name,
      PIPE_ACCESS_DUPLEX,
      PIPE_TYPE_BYTE | PIPE_WAIT,
      1,
      PIPE_BUFFER_BYTES,
      PIPE_BUFFER_BYTES,
      0,
      sa,
    );

  const hIn = makePipe(inName);
  const hOut = isValidHandle(hIn) ? makePipe(outName) : null;
  const hErr = isValidHandle(hOut) ? makePipe(errName) : null;
  if (!isValidHandle(hIn) || !isValidHandle(hOut) || !isValidHandle(hErr)) {
    const winErr = k32.getLastError();
    if (isValidHandle(hIn)) k32.closeHandle(hIn);
    if (isValidHandle(hOut)) k32.closeHandle(hOut);
    if (isValidHandle(hErr)) k32.closeHandle(hErr);
    return fail(winErr);
  }

  const startupInfo = Buffer.alloc(STARTUPINFOW_BYTES);
  startupInfo.writeUInt32LE(STARTUPINFOW_BYTES, 0);
  startupInfo.writeUInt32LE(STARTF_USESTDHANDLES, 60);
  startupInfo.writeBigUInt64LE(handleAddress(hIn), 80);
  startupInfo.writeBigUInt64LE(handleAddress(hOut), 88);
  startupInfo.writeBigUInt64LE(handleAddress(hErr), 96);

  const procInfo = Buffer.alloc(PROCESS_INFORMATION_BYTES);
  const cmdLine = buildWindowsCommandLine(options.command, options.args);
  const envBlock = buildWindowsEnvBlock(options.env);

  const ok = k32.createProcess(
    null,
    cmdLine,
    null,
    null,
    1, // bInheritHandles = TRUE
    CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
    envBlock,
    options.cwd ?? null,
    startupInfo,
    procInfo,
  );
  if (!ok) {
    const winErr = k32.getLastError();
    k32.closeHandle(hIn);
    k32.closeHandle(hOut);
    k32.closeHandle(hErr);
    return fail(winErr);
  }

  const hProcess = koffi.decode(procInfo, 0, "void*");
  const hThread = koffi.decode(procInfo, 8, "void*");
  const pid = procInfo.readUInt32LE(16);

  // Clear inheritance immediately so no concurrent spawn in this process can
  // inherit these pipe handles while the client waits for its sockets.
  k32.setHandleInformation(hIn, HANDLE_FLAG_INHERIT, 0);
  k32.setHandleInformation(hOut, HANDLE_FLAG_INHERIT, 0);
  k32.setHandleInformation(hErr, HANDLE_FLAG_INHERIT, 0);

  let killed = false;
  let exited = false;
  let failedStart = false;
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let threadClosed = false;
  let processClosed = false;
  let pipesClosed = false;

  const closePipes = () => {
    if (pipesClosed) return;
    pipesClosed = true;
    k32.closeHandle(hIn);
    k32.closeHandle(hOut);
    k32.closeHandle(hErr);
  };
  const closeThread = () => {
    if (threadClosed) return;
    threadClosed = true;
    k32.closeHandle(hThread);
  };
  const closeProcess = () => {
    if (processClosed) return;
    processClosed = true;
    k32.closeHandle(hProcess);
  };

  // Assign the suspended process to the crew, task, and endWithApp jobs before
  // its first instruction runs. If `onSpawn` throws, terminate the suspended
  // process, close all handles, and report the error asynchronously.
  let onSpawnError: unknown;
  try {
    options.onSpawn?.(pid);
  } catch (err) {
    onSpawnError = err;
  }
  if (onSpawnError !== undefined) {
    k32.terminateProcess(hProcess, 1);
    closeThread();
    closePipes();
    closeProcess();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdin.end();
    stdout.end();
    stderr.end();
    const proc = Object.defineProperties(emitter, {
      pid: { get: () => pid, enumerable: true },
      stdin: { value: stdin as Writable, enumerable: true },
      stdout: { value: stdout as Readable, enumerable: true },
      stderr: { value: stderr as Readable, enumerable: true },
      killed: { get: () => true, enumerable: true },
      exitCode: { get: () => null, enumerable: true },
      signalCode: { get: () => "SIGTERM" as NodeJS.Signals, enumerable: true },
      kill: { value: () => false, enumerable: true },
    }) as WindowsHiddenProcess;
    const error = onSpawnError instanceof Error ? onSpawnError : new Error(String(onSpawnError));
    process.nextTick(() => {
      proc.emit("error", error);
      proc.emit("exit", null, "SIGTERM");
    });
    return proc;
  }

  const openSocket = options.connectPipe ?? connect;
  const inSocket: Socket = openSocket(inName);
  const outSocket: Socket = openSocket(outName);
  const errSocket: Socket = openSocket(errName);

  const failBeforeResume = (err: Error) => {
    if (failedStart || exited || killed) return;
    failedStart = true;
    exited = true;
    killed = true;
    exitCode = null;
    signalCode = "SIGTERM";
    clearInterval(poll);
    options.signal?.removeEventListener("abort", onAbort);
    k32.terminateProcess(hProcess, 1);
    closeThread();
    closePipes();
    closeProcess();
    inSocket.destroy();
    outSocket.destroy();
    errSocket.destroy();
    process.nextTick(() => {
      emitter.emit("error", err);
      emitter.emit("exit", null, "SIGTERM");
    });
  };

  let connected = 0;
  const onSocketError = (err: Error) => {
    if (connected < 3 && !exited && !killed) failBeforeResume(err);
    // Ignore unsolicited socket errors once the client has started, been killed, or ended.
  };
  inSocket.on("error", onSocketError);
  outSocket.on("error", onSocketError);
  errSocket.on("error", onSocketError);

  const onSocketConnect = () => {
    connected++;
    if (connected < 3 || exited || failedStart) return;
    if (!threadClosed) {
      k32.resumeThread(hThread);
      closeThread();
    }
    // Closing the parent's copies ensures EOF propagates when the child exits.
    closePipes();
  };
  inSocket.once("connect", onSocketConnect);
  outSocket.once("connect", onSocketConnect);
  errSocket.once("connect", onSocketConnect);

  const exitBuf = Buffer.alloc(4);
  const finish = (code: number, defer = false) => {
    if (exited) return;
    exited = true;
    clearInterval(poll);
    options.signal?.removeEventListener("abort", onAbort);
    closeThread();
    closePipes();
    closeProcess();
    if (killed) {
      exitCode = null;
      signalCode = "SIGTERM";
    } else {
      exitCode = code;
      signalCode = null;
    }
    if (defer) {
      process.nextTick(() => emitter.emit("exit", exitCode, signalCode));
    } else {
      emitter.emit("exit", exitCode, signalCode);
    }
  };

  const checkExit = (defer = false) => {
    if (exited || processClosed) return;
    if (k32.getExitCodeProcess(hProcess, exitBuf)) {
      const code = exitBuf.readUInt32LE(0);
      if (code !== STILL_ACTIVE) finish(code, defer);
    }
  };

  const poll = setInterval(() => checkExit(false), EXIT_POLL_MS);
  poll.unref();
  outSocket.once("close", () => checkExit(false));

  const kill = (_signal?: NodeJS.Signals | number, defer = false): boolean => {
    if (exited || processClosed) return false;
    killed = true;
    const terminated = k32.terminateProcess(hProcess, 1) !== 0;
    closeThread();
    closePipes();
    inSocket.destroy();
    checkExit(defer);
    return terminated;
  };

  const onAbort = () => {
    kill("SIGTERM", false);
  };
  if (options.signal) {
    if (options.signal.aborted) kill("SIGTERM", true);
    else options.signal.addEventListener("abort", onAbort, { once: true });
  }

  return Object.defineProperties(emitter, {
    pid: { get: () => pid, enumerable: true },
    stdin: { value: inSocket as Writable, enumerable: true },
    stdout: { value: outSocket as Readable, enumerable: true },
    stderr: { value: errSocket as Readable, enumerable: true },
    killed: { get: () => killed, enumerable: true },
    exitCode: { get: () => exitCode, enumerable: true },
    signalCode: { get: () => signalCode, enumerable: true },
    kill: { value: (signal?: NodeJS.Signals | number) => kill(signal, false), enumerable: true },
  }) as WindowsHiddenProcess;
}
