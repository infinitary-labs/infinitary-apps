import { Buffer, constants } from "node:buffer";
import { type ChildProcess, spawn } from "node:child_process";
import { win32 } from "node:path";
import type { Readable } from "node:stream";
import { addAbortSignal } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { clearTimeout, setTimeout } from "node:timers";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";

export class FrameTooLargeError extends RangeError {
  readonly maxFrameBytes: number;
  constructor(maxFrameBytes: number) {
    // i18n-exempt: ported pi-vibe-acp transport, model or diagnostic text; visible copy moves to the catalog with the Vibe surface
    super(`Agent frame exceeds ${maxFrameBytes} bytes`);
    this.maxFrameBytes = maxFrameBytes;
    this.name = "FrameTooLargeError";
  }
}

export type ReadFramesOptions = {
  maxFrameBytes: number;
  signal?: AbortSignal;
};

/**
 * Read UTF-8 lines without LF or its preceding CR. Empty lines and a nonempty
 * final line without LF are yielded. JSON parsing belongs to the caller.
 */
export async function* readFrames(
  source: Readable,
  { maxFrameBytes, signal }: ReadFramesOptions,
): AsyncGenerator<string, void, void> {
  if (
    !Number.isSafeInteger(maxFrameBytes) ||
    maxFrameBytes <= 0 ||
    maxFrameBytes > constants.MAX_STRING_LENGTH
  ) {
    throw new RangeError("Invalid maxFrameBytes");
  }
  if (source.readableEncoding !== null || source.readableObjectMode) {
    throw new TypeError("readFrames requires an unencoded byte stream");
  }
  signal?.throwIfAborted();
  if (signal) addAbortSignal(signal, source);
  let pending = Buffer.alloc(0);
  let used = 0;
  try {
    for await (const chunk of source) {
      if (!Buffer.isBuffer(chunk)) throw new TypeError("readFrames requires byte chunks");
      let start = 0;
      while (start < chunk.length) {
        signal?.throwIfAborted();
        const lf = chunk.indexOf(0x0a, start);
        const end = lf === -1 ? chunk.length : lf;
        const size = used + end - start;
        if (size > maxFrameBytes) throw new FrameTooLargeError(maxFrameBytes);
        if (used === 0 && lf !== -1) {
          yield chunk.toString("utf8", start, end - Number(end > start && chunk[end - 1] === 0x0d));
        } else {
          if (size > pending.length) {
            const grown = Buffer.allocUnsafe(
              Math.min(maxFrameBytes, Math.max(256, size, pending.length * 2)),
            );
            pending.copy(grown, 0, 0, used);
            pending = grown;
          }
          chunk.copy(pending, used, start, end);
          used = size;
          if (lf !== -1) {
            const line = pending.toString("utf8", 0, used - Number(pending[used - 1] === 0x0d));
            used = 0;
            yield line;
          }
        }
        start = end + 1;
      }
    }
    signal?.throwIfAborted();
    if (used > 0) yield pending.toString("utf8", 0, used);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}

export interface AgentStdioOptions {
  stderrTailBytes?: number;
  onStderr?: (chunk: string) => void;
}

export interface AgentProcessOptions extends AgentStdioOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
  signal?: AbortSignal;
}

export interface StopOptions {
  graceful?: boolean;
  graceMs?: number;
  killWaitMs?: number;
}

export type Exit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
};

export interface AgentStdio {
  stderrTail(): string;
  write(frame: unknown, options?: { signal?: AbortSignal }): Promise<void>;
}

export interface AgentProcess extends AgentStdio {
  readonly stdout: Readable;
  readonly closed: Promise<Exit>;
  readonly writable: boolean;
  readonly exitCode: number | null;
  stop(options?: StopOptions): Promise<Exit>;
}

function nonnegative(value: number, name: string, maximum = 2_147_483_647): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new RangeError(`Invalid ${name}`);
  }
  return value;
}

async function within<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function alive(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

function signalProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!alive(child)) return;
  try {
    if (hostPlatform() !== "win32") process.kill(-(child.pid as number), signal);
    else child.kill(signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function forceProcess(child: ChildProcess, deadlineMs: number): void {
  if (!alive(child)) return;
  if (hostPlatform() !== "win32") {
    signalProcess(child, "SIGKILL");
    return;
  }
  const systemRoot = hostEnv().SystemRoot;
  if (!systemRoot || !win32.isAbsolute(systemRoot)) {
    child.kill();
    return;
  }
  const taskkill = win32.join(systemRoot, "System32", "taskkill.exe");
  const task = spawn(taskkill, ["/T", "/F", "/PID", String(child.pid)], {
    stdio: "ignore",
    windowsHide: true,
  });
  const fallback = () => {
    if (alive(child)) child.kill();
  };
  const deadline = setTimeout(() => {
    task.kill();
    fallback();
  }, deadlineMs);
  task.once("error", fallback);
  task.once("exit", (code) => {
    if (code !== 0) fallback();
  });
  task.once("close", () => clearTimeout(deadline));
  task.unref();
}

export function attachAgentStdio(
  { stdin, stderr }: Pick<ChildProcess, "stdin" | "stderr">,
  options: AgentStdioOptions = {},
): AgentStdio {
  const tailLimit = nonnegative(options.stderrTailBytes ?? 8192, "stderrTailBytes");
  if (stderr && (stderr.readableEncoding !== null || stderr.readableObjectMode)) {
    throw new TypeError(
      "attachAgentStdio requires stderr in byte mode: attach before setting an encoding",
    );
  }
  let tail = Buffer.alloc(0);
  stdin?.on("error", () => {});
  const stderrObserver = options.onStderr;
  const decoder = stderrObserver !== undefined ? new StringDecoder("utf8") : undefined;
  const observeStderr = (text: string) => {
    if (text) stderrObserver?.(text);
  };
  stderr?.on("data", (chunk: Buffer) => {
    if (tailLimit) {
      tail =
        chunk.length >= tailLimit
          ? Buffer.from(chunk.subarray(-tailLimit))
          : Buffer.concat([
              tail.subarray(Math.max(0, tail.length + chunk.length - tailLimit)),
              chunk,
            ]);
    }
    observeStderr(decoder?.write(chunk) ?? "");
  });
  if (decoder) stderr?.once("end", () => observeStderr(decoder.end()));
  return {
    stderrTail: () => tail.toString("utf8"),
    async write(frame, writeOptions = {}) {
      if (!stdin?.writable) throw new Error("Agent process stdin is closed");
      writeOptions.signal?.throwIfAborted();
      const line = JSON.stringify(frame);
      if (line === undefined)
        throw new TypeError("Agent process frame is not serializable as JSON");
      const signal = writeOptions.signal;
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        try {
          stdin.write(`${line}\n`, (failure) => {
            signal?.removeEventListener("abort", abort);
            if (failure) reject(failure);
            else resolve();
          });
        } catch (failure) {
          signal?.removeEventListener("abort", abort);
          reject(failure);
        }
      });
    },
  };
}

export function startAgentProcess(
  command: string,
  args: readonly string[],
  options: AgentProcessOptions,
): AgentProcess {
  nonnegative(options.stderrTailBytes ?? 8192, "stderrTailBytes");
  options.signal?.throwIfAborted();
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    detached: hostPlatform() !== "win32",
    windowsHide: true,
    windowsVerbatimArguments: options.windowsVerbatimArguments,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdio = attachAgentStdio(child, options);
  let error: Error | undefined;
  let stopping: Promise<Exit> | undefined;
  let accepting = true;
  let forced: Promise<Exit> | undefined;
  let forcedBegan: Promise<void> | undefined;
  let wakeForced: (() => void) | undefined;
  const closed = new Promise<Exit>((resolve) => {
    child.on("error", (failure) => {
      error ??= failure;
    });
    child.once("close", (code, signal) => resolve({ code, signal, ...(error ? { error } : {}) }));
  });
  async function waitForClose(ms: number): Promise<Exit | undefined> {
    let timer: NodeJS.Timeout | undefined;
    forcedBegan ??= new Promise<void>((resolve) => {
      wakeForced = () => resolve();
    });
    try {
      return await Promise.race([
        closed,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), ms);
        }),
        forcedBegan.then(() => undefined),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  function force(deadlineMs: number): Promise<Exit> {
    if (forced) return forced;
    forceProcess(child, deadlineMs);
    forced = (async () => {
      const killed = await within(closed, deadlineMs);
      if (killed) return killed;
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      throw new Error("Agent process did not close within the shutdown deadline");
    })();
    wakeForced?.();
    return forced;
  }
  return {
    stdout: child.stdout as Readable,
    closed,
    get writable() {
      return accepting && alive(child) && (child.stdin?.writable ?? false);
    },
    get exitCode() {
      return child.exitCode;
    },
    stderrTail: stdio.stderrTail,
    async write(frame, writeOptions) {
      if (!accepting) throw new Error("Agent process stdin is closed");
      await stdio.write(frame, writeOptions);
    },
    async stop({ graceful = true, graceMs = 750, killWaitMs = 2500 } = {}) {
      nonnegative(graceMs, "graceMs");
      nonnegative(killWaitMs, "killWaitMs");
      accepting = false;
      if (stopping) return graceful ? stopping : force(killWaitMs);
      stopping = (async () => {
        if (graceful) {
          child.stdin?.end();
          const drained = await waitForClose(graceMs);
          if (drained) return drained;
          if (forced) return forced;
          if (hostPlatform() !== "win32" && alive(child)) {
            signalProcess(child, "SIGTERM");
            const terminated = await waitForClose(graceMs);
            if (terminated) return terminated;
            if (forced) return forced;
          }
        }
        return force(killWaitMs);
      })().catch((failure: unknown) => {
        stopping = undefined;
        forced = undefined;
        forcedBegan = undefined;
        wakeForced = undefined;
        throw failure;
      });
      return stopping;
    },
  };
}
