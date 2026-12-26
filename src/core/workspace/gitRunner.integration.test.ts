import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bundleGitRunProcess } from "../../../tests/helpers/gitRunProcessBundle";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostChildProcess, HostChildSpawner } from "../host";
import { forkChildProcess } from "../sql/forkChildProcess";
import { git } from "./git";
import { type GitProcessOptions, runGitProcess } from "./gitProcess";
import { adoptGitRunner, runGitApart } from "./gitRunner";

/**
 * The app's gits run by the process built for them, on a real repository
 * (outside report #2086). Moving a git there is for the app's main thread
 * alone: whoever asked for it reads the same answer and the same failure, to
 * the field, since callers tell a missing git, a time limit and a stop apart
 * by those fields.
 */

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

// This file chains real git and is not about the utility-QoS clamp (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

let repo: string;
let child: HostChildProcess;
let release: () => void;
/** The message types the process was sent, which show that a git ran there. */
const sent: string[] = [];

beforeAll(async () => {
  repo = realpathSync(scratchDir("infinitary-git-runner-"));
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo]);
  const forked = forkChildProcess(await bundleGitRunProcess("src/core/workspace/gitRunProcess.ts"));
  await new Promise<void>((ready) => {
    const spawner: HostChildSpawner = {
      spawn: () => {
        const started = forked.spawn();
        child = {
          ...started,
          postMessage: (message) => {
            sent.push((message as { type: string }).type);
            started.postMessage(message);
          },
        };
        return child;
      },
    };
    release = adoptGitRunner(spawner);
    child.onMessage((message) => {
      if ((message as { type: string }).type === "ready") ready();
    });
  });
});

afterAll(() => release());

type Run = typeof runGitProcess;

/** What a caller can read of one run, however it ended. */
async function read(run: Promise<string>) {
  return run.then(
    (stdout) => ({ stdout }),
    (error: Error) => ({
      kind: error.constructor.name,
      name: error.name,
      message: error.message,
      cause: error.cause,
      fields: { ...error },
    }),
  );
}

const plain = (over: Partial<GitProcessOptions> = {}): GitProcessOptions => ({
  env: { ...process.env, LC_ALL: "C" },
  maxBuffer: 1024 * 1024,
  ...over,
});

/** Runs a program that never ends by itself, and stops it once it has started. */
function stopped(run: Run) {
  const leaving = new AbortController();
  const answer = run("sleep", ["60"], plain({ signal: leaving.signal }));
  setTimeout(() => leaving.abort("the caller left"), 200);
  return answer;
}

it.each<[string, (run: Run) => Promise<string>, object]>([
  [
    "its output",
    (run) => run("git", ["-C", repo, "symbolic-ref", "HEAD"], plain()),
    { stdout: "refs/heads/main\n" },
  ],
  [
    "what it reads from its input",
    (run) => run("git", ["hash-object", "--stdin"], plain({ input: "one line\n" })),
    { stdout: "e3c0674801dab4e79d2b763c3909bb53b082ef48\n" },
  ],
  [
    "a git that fails",
    (run) => run("git", ["-C", repo, "rev-parse", "--verify", "gone"], plain()),
    {
      kind: "Error",
      fields: { code: 128, killed: false, stderr: "fatal: Needed a single revision\n" },
    },
  ],
  [
    "a program that is not there",
    (run) => run(join(repo, "no-git"), ["status"], plain()),
    { kind: "Error", fields: { code: "ENOENT", syscall: "spawn <repo>/no-git" } },
  ],
  [
    "more output than its limit",
    (run) => run("git", ["-C", repo, "symbolic-ref", "HEAD"], plain({ maxBuffer: 4 })),
    {
      kind: "RangeError",
      fields: { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER", stdout: "refs" },
    },
  ],
  [
    "a time limit",
    (run) => run("sleep", ["60"], plain({ timeoutMs: 200 })),
    { kind: "Error", fields: { code: null, killed: true, signal: "SIGTERM" } },
  ],
  [
    "a stop its caller asked for",
    stopped,
    { name: "AbortError", cause: "the caller left", fields: { code: "ABORT_ERR" } },
  ],
])("answers the same as a git started here: %s", async (_what, ask, expected) => {
  const before = sent.length;
  const [here, apart] = await Promise.all([read(ask(runGitProcess)), read(ask(runGitApart))]);
  expect(sent.slice(before)).toContain("run");
  expect(JSON.parse(JSON.stringify(apart).replaceAll(repo, "<repo>"))).toMatchObject(expected);
  expect(apart).toEqual(here);
});

it("runs the app's own git commands, past a Ctrl-C in the terminal that started the app", async () => {
  process.kill(child.pid ?? 0, "SIGINT");
  const before = sent.length;
  expect((await git(repo, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/main");
  expect(sent.slice(before)).toEqual(["run"]);
});

/**
 * A move to another computer notes each copying git's number as it starts, so an undo after the app
 * ended can end that git first (docs/devices.md).
 */
it("starts a git whose caller notes its number from the app, which hears it at once", async () => {
  const before = sent.length;
  const noted: number[] = [];
  const answer = runGitApart(
    "git",
    ["-C", repo, "symbolic-ref", "HEAD"],
    plain({ onStart: (pid) => noted.push(pid) }),
  );
  expect(noted).toHaveLength(1);
  expect(await answer).toBe("refs/heads/main\n");
  expect(sent.slice(before)).toEqual([]);
});

it("fails a git whose process ended under it, and starts the next one from the app", async () => {
  const cut = read(runGitApart("sleep", ["60"], plain({ timeoutMs: 15_000 })));
  child.kill();
  expect(await cut).toMatchObject({
    message: "Command failed: sleep 60\nthe process that runs git ended",
    fields: { cmd: "sleep 60", stdout: "", stderr: "" },
  });
  const before = sent.length;
  expect((await git(repo, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/main");
  expect(sent.slice(before)).toEqual([]);
});
