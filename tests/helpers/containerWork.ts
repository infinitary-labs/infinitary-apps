import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { inProcess } from "@core/environments/containerDriver";
import { DriverHost } from "@core/environments/driverHost";
import { TaskEnvironments } from "@core/environments/taskEnvironments";
import { PlacedTasks } from "@core/helper/placedTasks";
import { WorkingCopies } from "@core/helper/workingCopies";
import { configureGitRoute } from "@core/hostEnv";
import { KeyedTurns } from "@core/keyedTurns";
import { git } from "@core/workspace/git";
import { forgetInside } from "@core/workspace/insideCopy";
import { expect } from "vitest";
import { ContainerDriver } from "../../worker-environments/drivers/container/driver.ts";
import { nameOf } from "../../worker-environments/drivers/container/ledger.ts";
import { providerFailed } from "../../worker-environments/lib/protocol.ts";
import { MemoryComputer } from "../worker-environments/memoryRuntime";
import { apartExec } from "./apartExec";
import { scratchDir } from "./scratchDirs";

/**
 * A computer whose one task works in a container that shares no folder with
 * it, for the tests of what becomes of that work once nothing closes the
 * task: git is the real one, over a container app kept in memory, whose
 * insides are folders of their own (`apartExec`), and which can stop
 * answering after any number of questions.
 */

/** What a command does inside, each file of that work with its text where this process may read it, and what the container then stays for. */
export type HeldWork = { make: string; files: Record<string, string | null>; holds?: string };
export const WORK: Record<string, HeldWork> = {
  nothing: { make: "true", files: {} },
  "a commit and an edit": {
    make: "echo committed >work.txt; git add -A; git commit -qm work; echo edited >README.md",
    files: { "work.txt": "committed\n", "README.md": "edited\n" },
  },
  "a repository of its own": {
    make: "mkdir -p tools/kit; git -C tools/kit init -q; echo plan >tools/kit/plan.md",
    files: { "tools/kit/plan.md": "plan\n" },
    holds: "tools/kit",
  },
  "a file git cannot read": {
    make: "echo closed >closed.txt",
    files: { "closed.txt": null },
    holds: "closed.txt",
  },
  "both of these": {
    make: "mkdir -p tools/kit; git -C tools/kit init -q; echo plan >tools/kit/plan.md; echo closed >closed.txt",
    files: { "tools/kit/plan.md": "plan\n", "closed.txt": null },
    holds: "tools/kit, closed.txt",
  },
};

export const TASK = "t1";
/** How often a container app answers that never falls silent. */
export const ANSWERS_ALL = Number.POSITIVE_INFINITY;
const PERSON = ["Crew", "crew@example.test"];

/**
 * The worlds whose container is open, one at a time: the insides here share
 * this computer's loopback, where each container's git relay takes the one
 * port the way to the code hosts has.
 */
const opening = new KeyedTurns();

export type ContainerWorld = Awaited<ReturnType<typeof containerWorld>>;

/**
 * Whose task it is: one of a work service, whose folder is `app-home` or is
 * inside the first mate's there (`beside`), or one of the first mate itself
 * (`home`).
 */
export type WorldOf = "work" | "beside" | "home";

/**
 * A computer that runs one task in a container, whose command did `make`.
 * `start` puts it back there, as `before` left it, without the folders `gone`.
 */
export async function containerWorld(
  make: string,
  of: WorldOf,
  before?: (at: { homeData: string; dataDir: string; dir: string }) => void,
) {
  const root = join(realpathSync(scratchDir("container-work-")), "a folder");
  const homeData = join(root, "app-home");
  const dataDir = of === "beside" ? join(homeData, "work") : homeData;
  const tasksDir = join(dataDir, of === "home" ? "crewmates" : "tasks");
  const resourcesDir = join(root, "resources");
  const scripts = join(resourcesDir, "worker-environments");
  const exec = join(scripts, "drivers/container/exec.sh");
  mkdirSync(join(scripts, "drivers/container"), { recursive: true });
  // The driver keeps its record here, by which a sweep knows the runtime was used.
  mkdirSync(join(dataDir, "environments", "docker"), { recursive: true });
  symlinkSync(resolve("worker-environments/helpers"), join(scripts, "helpers"));
  const insideOf = apartExec(exec, dataDir);
  let computer = new MemoryComputer();
  const ends: Promise<unknown>[] = [];
  /** How often the container app was asked, and after how many it stops answering. */
  const app = { asked: 0, answers: ANSWERS_ALL, silent: false };
  const ask = async () => {
    app.silent = app.asked >= app.answers;
    if (app.silent) throw providerFailed("the container app does not answer", true);
    app.asked++;
  };
  const hostOf = (_runtime: string, scriptsDir: string) => {
    const driver = new ContainerDriver(computer.runtime("app", ask), computer.ledger());
    const host = new DriverHost({
      driver: {
        command: "/bin/sh",
        args: [join(scriptsDir, "drivers/container/exec.sh"), "docker", join(root, "ledger")],
      },
      owner: "this-app",
      connect: () => inProcess(driver),
    });
    const start = host.exec.bind(host);
    host.exec = async (...given) => {
      await ask();
      const started = await start(...given);
      ends.push(started.ended);
      return started;
    };
    return host;
  };

  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  await git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  await git(root, ["clone", "--quiet", origin, seed]);
  writeFileSync(join(seed, "README.md"), "# website\n");
  await git(seed, ["add", "-A"]);
  const [name, email] = PERSON;
  const me = ["-c", `user.name=${name}`, "-c", `user.email=${email}`];
  await git(seed, [...me, "commit", "-qm", "start"]);
  await git(seed, ["push", "--quiet", "origin", "HEAD:main"]);

  const copies = new WorkingCopies(dataDir, {
    runtimeFact: async (runtime) => ({ runtime, state: "ready" }),
  });
  const none = undefined;
  const { dir } = await copies.prepare(TASK, { origin }, none, none, none, none, none, "docker");
  const record = join(tasksDir, TASK);
  const evidence = join(record, "evidence");
  if (of === "home") mkdirSync(evidence, { recursive: true });
  else {
    const tasks = new PlacedTasks(dataDir, copies.worktreesDir);
    tasks.ensure(TASK);
    tasks.writeState(TASK, { turn: 1, seq: 1, kept: 1, closed: false });
  }
  const inApp = () =>
    new TaskEnvironments({
      stateDir: join(dataDir, "environments"),
      scriptsDir: scripts,
      owner: "this-app",
      folderOf: (taskId) => join(tasksDir, taskId),
      runsInside: () => true,
      copyInside: true,
      hostOf,
    });
  const environments = inApp();
  const task = { taskId: TASK, runtime: "docker" as const, cwd: dir, folders: [evidence] };
  await opening.run("the port", async () => {
    const { enter } = await environments.open(task);
    await run(enter, make, dir);
    await environments.dispose();
    await Promise.all(ends);
  });
  before?.({ homeData, dataDir, dir });

  const { id } = JSON.parse(readFileSync(join(record, "environment.json"), "utf8")) as {
    id: string;
  };
  const inside = insideOf(id, dataDir);
  const folders = of === "beside" ? [homeData] : [dataDir, inside];
  const first = computer;
  const saved = `${root} as it was`;
  const all = { recursive: true, verbatimSymlinks: true, preserveTimestamps: true };
  for (const folder of folders) cpSync(folder, join(saved, folder), all);

  return {
    homeData,
    dataDir,
    resourcesDir,
    dir,
    record,
    app,
    hostOf,
    inApp,
    container: nameOf(id),
    /** Where each file of the work is that stands now. */
    inContainer: (file: string) => join(insideOf(id, dir), file),
    /** Where the container has what this computer has at `path`. */
    inside: (path: string) => insideOf(id, path),
    computer: () => computer,
    /** The next try is another process, which remembers nothing of what came out. */
    forget: () => forgetInside(id),
    start: (gone: readonly string[] = []) => {
      for (const folder of folders) {
        rmSync(folder, { recursive: true, force: true });
        cpSync(join(saved, folder), folder, all);
      }
      for (const folder of gone) rmSync(folder, { recursive: true });
      const closed = join(insideOf(id, dir), "closed.txt");
      if (existsSync(closed)) chmodSync(closed, 0);
      computer = new MemoryComputer();
      for (const [key, one] of first.containers) computer.containers.set(key, { ...one });
      for (const [key, one] of first.claims) computer.claims.set(key, one);
      for (const [key, one] of first.marks) computer.marks.set(key, one);
      // The next try can be another process, which remembers nothing of what came out.
      forgetInside(id);
    },
    ended: () => Promise.all(ends),
  };
}

/** Runs `command` in the folder `cwd` by the shell `enter`, as the crewmate or the person who works there. */
export async function run(enter: string, command: string, cwd: string): Promise<void> {
  const [name, email] = PERSON;
  const child = spawn(enter, ["-c", `{ ${command}\n} 2>&1`], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_COMMITTER_NAME: name,
      GIT_COMMITTER_EMAIL: email,
    },
  });
  const ended = new Promise((done) => child.once("close", done));
  const out = await text(child.stdout);
  expect(await ended, out).toBe(0);
}

/**
 * Puts a container app's program on the search path and opens a way to the
 * code hosts, which a task's container needs, as a test file's first step.
 * Answers how to take both away.
 */
export async function installContainerApp(): Promise<() => void> {
  const path = process.env.PATH;
  const shared = realpathSync(scratchDir("container-work-bin-"));
  writeFileSync(join(shared, "docker"), "", { mode: 0o755 });
  writeFileSync(join(shared, "key"), "the-tasks-key\n");
  process.env.PATH = `${shared}:${path}`;
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  configureGitRoute({
    endpoint: `http://127.0.0.1:${port}`,
    helper: "/unused",
    hosts: () => ["github.com"],
    resetHosts: () => ["github.com"],
    taskKey: () => join(shared, "key"),
    fetchKey: () => join(shared, "key"),
    operationKey: () => ({ file: "", done: () => {} }),
  });
  return () => {
    process.env.PATH = path;
    configureGitRoute(undefined);
  };
}

/** The text of a file that stands, null for one this process may not read, or nothing for none. */
export const textAt = (file: string, readable: boolean) =>
  !existsSync(file) ? undefined : readable ? readFileSync(file, "utf8") : null;

/** From here the container app answers `answers` times. */
export function answering<W extends Pick<ContainerWorld, "app">>(one: W, answers: number): W {
  Object.assign(one.app, { asked: 0, answers, silent: false });
  return one;
}

/** Does `use` with every world at once, and ends only once all have, so a failure leaves none at work in the next test. */
export async function inEach<W, T>(
  worlds: ReadonlyMap<string, W>,
  use: (kind: string, one: W) => Promise<T>,
): Promise<T[]> {
  const all = await Promise.allSettled([...worlds].map(([kind, one]) => use(kind, one)));
  return all.map((one) => {
    if (one.status === "rejected") throw one.reason;
    return one.value;
  });
}
