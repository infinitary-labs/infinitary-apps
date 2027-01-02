/**
 * A project's local checks, run by the app for a crewmate in a real working
 * copy with real commands (issue 1822, as its maintainer welcomed it: the
 * app runs the listed commands at the exact commit the crewmate offers,
 * records each command, its result and that commit, and hands a failure
 * back as failed with nothing retried; docs/project-files.md, "Local checks").
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LocalCheckRun } from "@shared/localChecks";
import type { RepoView } from "@shared/repos";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TaskRecord } from "../storage/taskRecords";
import {
  type LocalCheckDeps,
  type LocalChecksEnd,
  LocalChecksRunning,
  localChecksEndWake,
  startLocalChecks,
} from "./localCheckRuns";
import { renderWake } from "./wakes";

function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@localhost", ...args],
    { encoding: "utf8" },
  ).trim();
}

/** A command line every shell runs the same: node, exiting with `code` after printing `said`. */
function node(code: number, said = ""): string {
  return `node -e "console.log('${said}'); process.exit(${code})"`;
}

/** A working copy on one commit, and a task in a repository whose applied file lists `commands`. */
function world(commands: string[] | undefined, runsIn: string | null = null) {
  const dir = scratchDir("infinitary-local-checks-");
  git(dir, "init", "--initial-branch=main");
  writeFileSync(join(dir, "README.md"), "Tide tables\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "init");
  const record = { id: "t1", repoId: "harbour", worktreeDir: dir } as TaskRecord;
  const written: LocalCheckRun[][] = [];
  const repo = {
    id: "harbour",
    runsIn,
    fileSettings: { settings: commands ? { localChecks: commands } : {} },
  } as RepoView;
  let clock = 1_000;
  const deps: LocalCheckDeps = {
    tasks: {
      get: (id) => (id === record.id ? record : undefined),
      delivery: {
        recordChangeEvidence: (_id, facts) => {
          if (facts.localChecks) {
            written.push(facts.localChecks);
            record.delivery = { mode: "direct-pr", localChecks: facts.localChecks };
          }
        },
      },
    },
    repos: { get: (id) => (id === repo.id ? repo : undefined) },
    now: () => clock++,
    running: new LocalChecksRunning(),
  };
  return { dir, record, deps, written, head: () => git(dir, "rev-parse", "HEAD") };
}

/** Starts the task's run: the call's answer, and the end it tells once. */
function start(deps: LocalCheckDeps) {
  const told: LocalChecksEnd[] = [];
  let tell: (end: LocalChecksEnd) => void = () => {};
  const ended = new Promise<LocalChecksEnd>((resolve) => {
    tell = (end) => {
      told.push(end);
      resolve(end);
    };
  });
  return { answer: startLocalChecks(deps, "t1", tell), ended, told };
}

/** The answer a run that started tells at its end. */
async function resultOf(deps: LocalCheckDeps): Promise<string> {
  const { answer, ended } = start(deps);
  expect(await answer).toContain("Started your");
  const end = await ended;
  return "answer" in end ? end.answer : "stopped";
}

/** A script that starts a program that never ends, writes its pid to `marker`, then runs `then`. */
function spawner(folder: string, stdio: "ignore" | "inherit", then: string) {
  const outside = scratchDir(folder);
  const marker = join(outside, "started").replaceAll("\\", "/");
  const script = join(outside, "spawn.js");
  writeFileSync(
    script,
    [
      "const { spawn } = require('node:child_process');",
      `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: '${stdio}' });`,
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(child.pid));`,
      then,
    ].join("\n"),
  );
  return { command: `node "${script.replaceAll("\\", "/")}"`, marker };
}

/** Whether `pid` is a live process; a zombie waiting for its parent to read it counts as ended. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

describe("local checks", () => {
  it("runs every command in order at the committed head and records each result", async () => {
    const { deps, written, head } = world([node(0, "lint ok"), node(0, "tests ok")]);
    const answer = await resultOf(deps);
    expect(written).toHaveLength(1);
    const [run] = written[0] as [LocalCheckRun];
    expect(run.commit).toBe(head());
    expect(run.total).toBe(2);
    expect(run.steps.map(({ command, outcome, exitCode }) => [command, outcome, exitCode])).toEqual(
      [
        [node(0, "lint ok"), "passed", 0],
        [node(0, "tests ok"), "passed", 0],
      ],
    );
    expect(answer).toContain(`All 2 local checks passed at ${head().slice(0, 7)}`);
  });

  it("stops at the first failure, hands back its output and retries nothing", async () => {
    const { deps, written } = world([node(0), node(3, "lint found 2 problems"), node(0)]);
    const answer = await resultOf(deps);
    const [run] = written[0] as [LocalCheckRun];
    expect(run.total).toBe(3);
    expect(run.steps.map(({ outcome, exitCode }) => [outcome, exitCode])).toEqual([
      ["passed", 0],
      ["failed", 3],
    ]);
    expect(answer).toContain("Local check 2 of 3 failed");
    expect(answer).toContain("lint found 2 problems");
    // A second run is the crewmate's call, and both stay on the record.
    await resultOf(deps);
    expect(written.at(-1)).toHaveLength(2);
  });

  it("refuses a working copy with uncommitted changes, running and recording nothing", async () => {
    const { dir, deps, written } = world([node(0)]);
    writeFileSync(join(dir, "README.md"), "Tide tables, edited\n");
    const answer = await start(deps).answer;
    expect(answer).toContain("not committed");
    expect(written).toEqual([]);
  });

  // The Dec 20 comment on issue 1822: a step that rewrites files must not
  // pass on files the commit does not hold.
  it("fails a command that exits 0 but leaves the working copy changed", async () => {
    const formatter = `node -e "require('fs').appendFileSync('README.md', 'formatted\\n')"`;
    const { deps, written } = world([formatter, node(0)]);
    await resultOf(deps);
    const [run] = written[0] as [LocalCheckRun];
    expect(run.steps.map(({ outcome, exitCode }) => [outcome, exitCode])).toEqual([
      ["changed-files", 0],
    ]);
  });

  // The maintainer's review of issue 1822's first part: a slow check must
  // not hold the crewmate's other commands, so the call answers at once and
  // the result comes when the run ends; two runs never both save.
  it("answers at once, refuses a second run meanwhile and tells the result at the end", async () => {
    const gate = join(scratchDir("infinitary-local-checks-gate-"), "open").replaceAll("\\", "/");
    const wait = `node -e "const f = require('fs'); const t = setInterval(() => { if (f.existsSync('${gate}')) { clearInterval(t); console.log('gate opened'); } }, 50)"`;
    const { deps, record, written, head } = world([wait]);
    const first = start(deps);
    expect(await first.answer).toContain("Started your 1 local checks");
    expect(written).toEqual([]);
    // The merge card's strip reads the commit a run is at while it goes.
    expect(deps.running.runningAt("t1")).toBe(head());
    expect(await start(deps).answer).toContain("already running");
    // A run recorded while this one goes on stays beside it.
    const earlier: LocalCheckRun = { commit: "e".repeat(40), at: 1, total: 1, steps: [] };
    record.delivery = { mode: "direct-pr", localChecks: [earlier] };
    writeFileSync(gate, "");
    const end = await first.ended;
    expect(end).toMatchObject({ passed: true });
    expect("answer" in end && end.answer).toContain("All 1 local checks passed");
    expect(written).toHaveLength(1);
    expect(written[0]).toHaveLength(2);
    expect(written[0]?.[0]).toEqual(earlier);
    expect(first.told).toHaveLength(1);
    expect(deps.running.runningAt("t1")).toBeUndefined();
  });

  // The same review: the crewmate hears the result as it hears a background job's end.
  it("tells a run's end as a background job's end, once", async () => {
    const { deps } = world([node(1, "2 problems")]);
    const answer = await resultOf(deps);
    const wake = localChecksEndWake("t1", { at: 5_000, ms: 12_000, passed: false, answer });
    expect(wake.once).toBe("job-end:local-checks-5000:5000");
    const said = renderWake(wake);
    expect(said).toContain('"infinitary-change-axi local-checks" exited 1 after 12s');
    expect(said).toContain("Local check 1 of 1 failed");
    expect(said).toContain("2 problems");
  });

  // The review of issue 1822's first part: a check is one of its task's
  // programs, so the task's end stops it and everything it started. Its
  // maintainer's review: a stopped run failed nothing, so nothing is recorded.
  it("stops a running check and its programs when its task stops, recording nothing", async () => {
    const hold = spawner("infinitary-local-checks-hold-", "ignore", "setInterval(() => {}, 1000);");
    const { deps, written } = world([hold.command, node(0)]);
    const { answer, ended } = start(deps);
    expect(await answer).toContain("Started your 2 local checks");
    await vi.waitFor(() => expect(existsSync(hold.marker)).toBe(true), { timeout: 10_000 });
    const started = Number(readFileSync(hold.marker, "utf8"));
    deps.running.stop("t1");
    expect(await ended).toMatchObject({ stopped: true });
    expect(written).toEqual([]);
    await vi.waitFor(() => expect(alive(started)).toBe(false), { timeout: 10_000 });
  });

  // The maintainer's review of issue 1822's first part: the quit stops a
  // running check, whose process group would outlive the app, records
  // nothing, and keeps its end for the next start instead of telling it now.
  it("stops every running check at the quit, recording nothing and keeping its end for the next start", async () => {
    const hold = spawner("infinitary-local-checks-quit-", "ignore", "setInterval(() => {}, 1000);");
    const { deps, written } = world([hold.command]);
    const { answer, told } = start(deps);
    expect(await answer).toContain("Started your 1 local checks");
    await vi.waitFor(() => expect(existsSync(hold.marker)).toBe(true), { timeout: 10_000 });
    const started = Number(readFileSync(hold.marker, "utf8"));
    // The quit answers the run's end for its task's lane, which tells it at the next start.
    expect(deps.running.stopAll(99_000)).toEqual([
      { taskId: "t1", end: expect.objectContaining({ quit: true }) },
    ]);
    // The run lets its place go just before it would tell its end.
    await vi.waitFor(() => expect(deps.running.has("t1")).toBe(false), { timeout: 10_000 });
    expect(told).toEqual([]);
    expect(written).toEqual([]);
    await vi.waitFor(() => expect(alive(started)).toBe(false), { timeout: 10_000 });
  });

  // The second review of issue 1822's first part: a program a check leaves
  // running ends with the check, rather than outliving the run and its task.
  it("ends what a check left running when the check closes", async () => {
    const leave = spawner("infinitary-local-checks-leftover-", "ignore", "child.unref();");
    const { deps, written } = world([leave.command]);
    expect(await resultOf(deps)).toContain("All 1 local checks passed");
    expect(written).toHaveLength(1);
    const left = Number(readFileSync(leave.marker, "utf8"));
    await vi.waitFor(() => expect(alive(left)).toBe(false), { timeout: 10_000 });
  });

  // The maintainer's review of issue 1822's first part: a check such as
  // `pnpm start & pnpm test:e2e` ends when its own command exits, though the
  // server it left running still holds its output open, instead of waiting
  // out its 30-minute limit and being recorded as timed out.
  it("ends a check when its command exits while a program it left holds the output open", async () => {
    const leave = spawner(
      "infinitary-local-checks-open-",
      "inherit",
      "console.log('suite passed'); child.unref();",
    );
    const { deps, written } = world([leave.command]);
    expect(await resultOf(deps)).toContain("All 1 local checks passed");
    const [run] = written[0] as [LocalCheckRun];
    expect(run.steps.map(({ outcome, exitCode }) => [outcome, exitCode])).toEqual([["passed", 0]]);
    const left = Number(readFileSync(leave.marker, "utf8"));
    await vi.waitFor(() => expect(alive(left)).toBe(false), { timeout: 10_000 });
  });

  // The captain's choice on the review of issue 1822's first part: skip
  // container and virtual machine tasks for now, since a listed command would
  // run on the home outside the isolation the person chose.
  it("runs nothing for a task whose commands run in a container", async () => {
    const { deps, written } = world([node(0)], "docker");
    expect(await start(deps).answer).toContain("container or virtual machine");
    expect(written).toEqual([]);
  });

  it("runs nothing in a project whose applied file lists no local checks", async () => {
    const { deps, written } = world(undefined);
    expect(await start(deps).answer).toContain("lists no localChecks");
    expect(written).toEqual([]);
  });
});
