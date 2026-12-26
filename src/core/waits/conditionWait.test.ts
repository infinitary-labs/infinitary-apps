import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type JobExit, JobManager } from "../jobs/jobManager";
import { startWaitFor, WAIT_FOR_MAX_TIMEOUT_SECONDS } from "./conditionWait";

vi.setConfig({ testTimeout: 15_000 });

const managers: JobManager[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const manager of managers.splice(0)) manager.killForOwner("task-wait");
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

/** Real jobs through the real JobManager: the watcher's exit is the wake. */
function realWaiter() {
  let wake: (exit: JobExit) => void = () => {};
  const woke = new Promise<JobExit>((resolve) => {
    wake = resolve;
  });
  const manager = new JobManager({ onExit: (exit) => wake(exit) });
  managers.push(manager);
  return {
    wake: woke,
    start: (input: Parameters<typeof startWaitFor>[1]) =>
      startWaitFor((job) => manager.run(job), input),
  };
}

async function listenAnswering(status: number): Promise<string> {
  const server = createServer((_request, response) => {
    response.statusCode = status;
    response.end("ok");
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/ready`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

describe("wait_for watcher", () => {
  // Intent: issue #2721 - a worker waits for a file to appear by registering
  // the wait and ending its turn; the app wakes it when the file appears.
  it("wakes the task when the file appears, naming the hold", async () => {
    const dir = scratchDir("infinitary-wait-file-");
    const path = join(dir, "ready 'file'.txt");
    const waiter = realWaiter();
    const receipt = await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "file",
      path,
      timeoutSeconds: 10,
    });
    expect(receipt).toContain("End your turn");
    expect(receipt).toMatch(/background job [0-9a-f]{8}/);
    setTimeout(() => writeFileSync(path, "ready"), 150);
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(0);
    expect(exit.tail).toContain(`wait_for held: file exists: ${path}`);
  });

  // Intent: issue #2721 - the timeout is the other wake, saying the condition never held.
  it("wakes the task on timeout, naming the timeout and the missing file", async () => {
    const dir = scratchDir("infinitary-wait-timeout-");
    const waiter = realWaiter();
    const started = Date.now();
    await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "file",
      path: join(dir, "never.txt"),
      timeoutSeconds: 1,
    });
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(124);
    expect(exit.tail).toContain("wait_for timed out after 1s: file did not appear");
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  // Intent: issue #2721 - a URL condition holds when the URL answers.
  it("wakes the task when the URL answers", async () => {
    const url = await listenAnswering(204);
    const dir = scratchDir("infinitary-wait-url-");
    const waiter = realWaiter();
    await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "url",
      url,
      timeoutSeconds: 10,
    });
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(0);
    expect(exit.tail).toContain(`wait_for held: URL answered: ${url}`);
  });

  // Intent: issue #2721 - a URL that keeps failing wakes the task at its timeout.
  it("wakes the task on timeout when the URL keeps failing", async () => {
    const url = await listenAnswering(500);
    const dir = scratchDir("infinitary-wait-url-timeout-");
    const waiter = realWaiter();
    await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "url",
      url,
      timeoutSeconds: 1,
    });
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(124);
    expect(exit.tail).toContain("wait_for timed out after 1s: URL did not answer");
  });

  // Intent: issue #2721 - a command condition holds when the command exits,
  // and the wake carries its exit code.
  it("wakes the task when the command exits, with its exit code", async () => {
    const dir = scratchDir("infinitary-wait-command-");
    const waiter = realWaiter();
    await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "command",
      command: "printf 'command ran\\n'; exit 3",
      timeoutSeconds: 10,
    });
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(3);
    expect(exit.tail).toContain("command ran");
    expect(exit.tail).toContain("wait_for held: command exited 3");
  });

  // Intent: issue #2721 - a command that outlives the wait wakes the task at the
  // timeout, and the command is stopped rather than left running.
  it("wakes the task on timeout and stops a command that keeps running", async () => {
    const dir = scratchDir("infinitary-wait-command-timeout-");
    const pidPath = join(dir, "watched.pid");
    const waiter = realWaiter();
    await waiter.start({
      ownerId: "task-wait",
      cwd: dir,
      kind: "command",
      command: `printf '%s\\n' "$$" > '${pidPath}'; exec sleep 30`,
      timeoutSeconds: 1,
    });
    const exit = await waiter.wake;
    expect(exit.exitCode).toBe(124);
    expect(exit.tail).toContain("wait_for timed out after 1s: command still running, stopped");
    expect(existsSync(pidPath)).toBe(true);
    const pid = Number(readFileSync(pidPath, "utf8").trim());
    expect(pid).toBeGreaterThan(0);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 2_000 });
  });

  // Intent: issue #2721 - a wait needs one valid condition and a bounded timeout;
  // invalid input is refused before any job starts.
  it("refuses an invalid timeout or URL before starting a job", async () => {
    const dir = scratchDir("infinitary-wait-invalid-");
    let ran = false;
    const runner = async () => {
      ran = true;
      return { kind: "done" as const, exitCode: 0, output: "" };
    };
    await expect(
      startWaitFor(runner, {
        ownerId: "task-wait",
        cwd: dir,
        kind: "file",
        path: join(dir, "a"),
        timeoutSeconds: 0,
      }),
    ).rejects.toThrow(
      `timeout_seconds must be a whole number from 1 to ${WAIT_FOR_MAX_TIMEOUT_SECONDS}.`,
    );
    await expect(
      startWaitFor(runner, {
        ownerId: "task-wait",
        cwd: dir,
        kind: "url",
        url: "ftp://example.test/file",
        timeoutSeconds: 5,
      }),
    ).rejects.toThrow("url must be a full http or https address.");
    expect(ran).toBe(false);
  });
});
