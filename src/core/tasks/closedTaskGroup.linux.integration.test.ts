import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { totalmem, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { leftoversLine } from "@shared/leftoverPrograms";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildTaskKeeper } from "../../../scripts/build-load-supervisor";
import { runsOnLinux } from "../../../tests/helpers/linuxSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { claudeClientSpawn } from "../claude/claudeClientProcess";
import {
  type CrewGroups,
  crewCeiling,
  taskFolder as groupFolder,
  resetCrewGroups,
  startCrewGroups,
  taskSlice,
} from "../crewGroups";
import { hostEnv } from "../hostEnv";
import { linuxSlices } from "../placed/taskScopes";
import { asTaskProgram, keepTaskProgramsThrough, resetTaskKeeper } from "../taskPrograms";
import { sweepLeftovers } from "./leftoverPrograms";
import { readStops, taskStopsCommand } from "./taskStops";

/**
 * Issue #3422: on Linux a closed task's programs ran on when they worked
 * outside its folders. The older close tests start their leftovers inside
 * those folders and with no Linux group, so they never saw it. These start
 * real programs in real systemd slices, end the session that started them
 * and close the task (docs/leftover-programs.md, "Programs left in its
 * group"). A computer with no user systemd skips them by name.
 */

const runtimeDir = `/run/user/${process.getuid?.() ?? -1}`;
const userctl = (...args: string[]) =>
  execFileSync("systemctl", ["--user", ...args], {
    env: { ...hostEnv(), XDG_RUNTIME_DIR: runtimeDir },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

function userSystemd(): boolean {
  try {
    return userctl("show", "--property=ControlGroup", "--value").startsWith("/");
  } catch {
    return false;
  }
}

/** One of a program's files under /proc; empty once it is gone, as one may be between two reads. */
function procFile(pid: number, file: string): string {
  try {
    return readFileSync(`/proc/${pid}/${file}`, "utf8").trim();
  } catch {
    return "";
  }
}
const argsOf = (pid: number) => procFile(pid, "cmdline");
const nameOf = (pid: number) => procFile(pid, "comm");
/** A program that ended and waits for its parent to notice does not count. */
const lives = (pid: number) =>
  !["Z", undefined].includes(procFile(pid, "stat").split(") ")[1]?.[0]);

const COUNTED = "echo >> started";
/** `leave` starts a program in a session of its own, so killing its starter's group no longer reaches it once it is counted. */
const LEAVE = `touch started; n=0
leave() { setsid bash -c '${COUNTED}; exec "$@"' leave "$@" & n=$((n+1)); }`;
const ALL_LEFT = 'until [ "$(wc -l < started)" -ge "$n" ]; do sleep 0.02; done';

describe.runIf(runsOnLinux(userSystemd))("the close of a task with real Linux groups", () => {
  vi.setConfig({ testTimeout: 20_000 });
  let crewFolder = "";
  let on: CrewGroups;
  const sessions: ChildProcess[] = [];
  const tasks: string[] = [];
  const units: string[] = [];

  beforeAll(async () => {
    if (!userSystemd()) {
      // Only on a runner made for one job (`runsOnLinux`): its user has no systemd until asked for.
      const sudo = (...args: string[]) => execFileSync("sudo", ["-n", ...args], { env: hostEnv() });
      sudo("loginctl", "enable-linger", userInfo().username);
      sudo("systemctl", "start", `user@${userInfo().uid}.service`);
    }
    const manager = userctl("show", "--property=ControlGroup", "--value");
    crewFolder = join("/sys/fs/cgroup", manager, "infinitary.slice/infinitary-crew.slice");
    // Set by hand, since the app's own start would size the crew slice of an Infinitary running here.
    on = {
      kind: "on",
      crewFolder,
      systemdRun: "/usr/bin/systemd-run",
      runtimeDir,
      oomPolicy: false,
      // systemd takes the option from version 254, and from 258 changes a program's words without it.
      expandOption: Number(/^systemd (\d+)/.exec(userctl("--version"))?.[1]) >= 254,
      ...crewCeiling(totalmem()),
    };
    resetCrewGroups(on);
    buildTaskKeeper();
    await keepTaskProgramsThrough({
      packaged: false,
      resourcesDir: "",
      appDir: resolve(__dirname, "../../.."),
    });
  }, 30_000);

  afterEach(() => {
    resetCrewGroups(on);
    for (const session of sessions.splice(0)) session.kill("SIGKILL");
    for (const task of tasks.splice(0))
      if (existsSync(groupFolder(crewFolder, task)))
        userctl("kill", "--signal=SIGKILL", taskSlice(task));
    for (const unit of units.splice(0)) userctl("stop", unit);
  });
  afterAll(() => {
    resetCrewGroups();
    resetTaskKeeper();
  });

  /**
   * A task whose session runs `script` outside the task's folders, and has since been killed, as a
   * close kills it. With `exits` it is the app's own client instead, still running, which runs that
   * once its input closes, as one writes its transcript.
   */
  async function closedSession(
    script: string,
    root = scratchDir("infinitary-task-group-"),
    exits?: string,
  ) {
    const id = `t${process.pid}x${tasks.length}`;
    tasks.push(id);
    const taskFolder = join(root, "crewmates", id);
    const temp = join(taskFolder, "temp");
    const outside = join(root, `${id}-outside`);
    for (const folder of [temp, outside]) mkdirSync(folder, { recursive: true });
    const lines = `cd '${outside}'\n${LEAVE}\n${script}\n${ALL_LEFT}\ntouch ready\n${exits ? `read -r _\n${exits}` : "sleep 1000"}`;
    const command = asTaskProgram("/bin/bash", ["-c", lines], "linux", { owner: id, label: "lab" });
    const session = exits
      ? (claudeClientSpawn({ owner: id })({
          command: "/bin/bash",
          args: ["-c", lines],
          cwd: temp,
          env: hostEnv(),
          signal: new AbortController().signal,
        }) as ChildProcess)
      : spawn(command.file, command.args, {
          cwd: temp,
          detached: true,
          stdio: "ignore",
          env: hostEnv(),
        });
    sessions.push(session);
    await expect.poll(() => existsSync(join(outside, "ready")), { timeout: 10_000 }).toBe(true);
    if (!exits) process.kill(-(session.pid as number), "SIGKILL");
    const members = async () =>
      ((await linuxSlices.members(groupFolder(crewFolder, id))) ?? []).filter(lives);
    // `leave` counts a program just before it becomes the one named, which a busy computer delays.
    await expect
      .poll(async () =>
        (await members()).filter((pid) => argsOf(pid).includes(`bash\0-c\0${COUNTED}`)),
      )
      .toEqual([]);
    const pid = (name: string) => Number(readFileSync(join(outside, `${name}.pid`), "utf8"));
    const left = async () => (await members()).map(nameOf);
    const close = (more: Partial<Parameters<typeof sweepLeftovers>[0]> = {}) =>
      sweepLeftovers({ taskId: id, taskFolder, folders: [temp], keeps: "keep", ...more });
    return { id, root, taskFolder, session, pid, left, close };
  }

  it("ends every program it left, wherever it works and whatever starts during the close", async () => {
    const task = await closedSession(`
      for i in $(seq 45); do leave sleep 900; done
      leave bash -c 'while :; do sleep 0.3 & sleep 0.02; done'`);
    expect((await task.left()).filter((name) => name === "sleep").length).toBeGreaterThanOrEqual(
      45,
    );

    const report = await task.close();

    const ended = report.programs.find((program) => program.name === "sleep");
    expect(ended).toMatchObject({ outcome: "ended" });
    expect(ended?.count).toBeGreaterThanOrEqual(45);
    expect(leftoversLine(report)).toMatch(
      /^Leftovers at close: \d+ programs it started ended \(sleep, bash\)\.$/,
    );
    // The keeper ends by itself once its last leftover has.
    await expect.poll(task.left).toEqual([]);
  });

  it("ends by force one that ignores the end request, after the grace period", async () => {
    const task = await closedSession(
      `leave bash -c 'trap "" TERM; touch deaf; exec sleep 900'
       until [ -e deaf ]; do sleep 0.02; done`,
    );
    const report = await task.close({ graceMs: 500 });
    expect(report.programs).toMatchObject([{ outcome: "killed", count: 1 }]);
    await expect.poll(task.left).toEqual([]);
  });

  // The review of issue #3422's fix: a close right after the app starts took "not known yet" for no groups.
  it("ends what is left when the close comes before the app knows it has groups", async () => {
    const task = await closedSession("leave sleep 900");
    resetCrewGroups();
    void startCrewGroups({
      platform: "linux",
      uid: userInfo().uid,
      env: { ...hostEnv(), XDG_RUNTIME_DIR: runtimeDir },
      // A computer's own root group has no memory.max, where a container's has one.
      read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
      exists: existsSync,
      // Each step takes the time of a real call, and changes no unit of an Infinitary running here.
      run: async (_file, args) => {
        const out = await promisify(execFile)(
          "systemctl",
          ["--user", "show", "--property=ControlGroup", "--value"],
          { env: { ...hostEnv(), XDG_RUNTIME_DIR: runtimeDir } },
        );
        if (args.includes("--property=ControlGroup")) return { ok: true, out: out.stdout };
        // The trial scope prints its words back, one on each line.
        const words = args.includes("printf") ? args.slice(args.indexOf("printf") + 2) : [];
        return { ok: true, out: words.map((word) => `${word}\n`).join("") };
      },
    });
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
  });

  // The live run for issue #3422 that reported nothing and left six programs: a close starts its sweep
  // while the session's client still exits, and until then what it left stands below the app.
  it("ends what is left when the close comes while the session is still exiting", async () => {
    const task = await closedSession("leave sleep 900", undefined, "sleep 0.5");
    task.session.stdin?.end();
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    await expect.poll(task.left).toEqual([]);
  });

  it("ends what holds the task's folders while the session is still exiting, without the groups", async () => {
    const task = await closedSession(
      `leave bash -c 'cd "$1"; exec sleep 900' hold "$OLDPWD"`,
      undefined,
      "sleep 0.5",
    );
    resetCrewGroups({ kind: "off", why: "no-user-systemd" });
    task.session.stdin?.end();
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended" }]);
    await expect.poll(task.left).toEqual([]);
  });

  it("says it could not check when the session does not end", async () => {
    const task = await closedSession("leave sleep 900", undefined, "sleep 900");
    const report = await task.close({ ownEndMs: 200 });
    expect(report).toMatchObject({ programs: [], holders: "unreadable" });
    expect(await task.left()).toContain("sleep");
  });

  it("leaves another open task's run alone", async () => {
    const task = await closedSession(`leave sleep 900; leave sleep 901; echo $! > other.pid`);
    const other = task.pid("other");
    const report = await task.close({ holders: { ownedElsewhere: (row) => row.group === other } });
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    expect(lives(other)).toBe(true);
  });

  it("leaves a shared machine and what it started alone", async () => {
    const root = scratchDir("infinitary-task-group-");
    // A machine by its name and by the disk it writes outside the task's folders.
    copyFileSync("/bin/bash", join(root, "qemu-system-x86_64"));
    const task = await closedSession(
      `leave sleep 900
       leave '${root}/qemu-system-x86_64' -c 'exec 3>>disk.img; setsid sleep 902 & echo $! > guest.pid; echo $$ > machine.pid; wait'
       until [ -s machine.pid ]; do sleep 0.05; done`,
      root,
    );
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    expect([lives(task.pid("machine")), lives(task.pid("guest"))]).toEqual([true, true]);
  });

  it("leaves a job the captain asked to keep alone", async () => {
    const unit = `infinitary-kept-test-${process.pid}`;
    units.push(unit);
    const task = await closedSession(
      `leave sleep 900
       systemd-run --user --quiet --collect --unit=${unit} sleep 903
       systemctl --user show --property=MainPID --value ${unit} > kept.pid`,
    );
    taskStopsCommand(task.taskFolder, Date.now).keep({
      label: "nightly job",
      check: `systemctl --user is-active ${unit}`,
      remove: `systemctl --user stop ${unit}`,
    });
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    expect(report.kept).toMatchObject([{ label: "nightly job" }]);
    expect(lives(task.pid("kept"))).toBe(true);
  });

  it("leaves what Infinitary itself still runs in the group alone", async () => {
    const task = await closedSession("leave sleep 900");
    const command = asTaskProgram("/bin/sleep", ["904"], "linux", { owner: task.id, label: "own" });
    const own = spawn(command.file, command.args, { stdio: "ignore", env: hostEnv() });
    sessions.push(own);
    await expect
      .poll(async () => (await task.left()).filter((name) => name === "sleep").length)
      .toBe(2);
    const report = await task.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    expect((await task.left()).filter((name) => name === "sleep")).toEqual(["sleep"]);
  });

  it("leaves a carried-on task's group to the successor's close when its stops go on", async () => {
    const first = await closedSession("leave sleep 900");
    const next = await closedSession("leave sleep 900", first.root);
    taskStopsCommand(first.taskFolder, Date.now).add({ label: "the server", command: "true" });

    const handed = await first.close({ handTo: { folder: next.taskFolder, key: "NEXT-1" } });
    expect(handed).toMatchObject({ handedTo: "NEXT-1", handed: 1, programs: [] });
    expect(await first.left()).toContain("sleep");

    const report = await next.close();
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 2 }]);
    await expect.poll(first.left).toEqual([]);
    expect(readStops(next.taskFolder)).toMatchObject({ stops: [] });
  });

  it("ends a carried-on task's group at its own close when it hands on no stop", async () => {
    const first = await closedSession("leave sleep 900");
    const report = await first.close({
      handTo: { folder: join(first.root, "crewmates", "next"), key: "NEXT-1" },
    });
    expect(report.programs).toMatchObject([{ name: "sleep", outcome: "ended", count: 1 }]);
    await expect.poll(first.left).toEqual([]);
  });
});
