import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../hostEnv";
import { ShellGroups } from "../../placed/shellGroups";
import { HeldShells, stopHolders } from "./heldShells";
import { holdTerminals } from "./holder";
import { holderRecordPath, SERVICE_HOLDERS } from "./holderLine";

// On Windows a crew shell's group is a job object its service made, which the
// holder, another program, has to open by its name. Here the job is made by a
// program of its own, as the service makes it, and the program that asks the
// holder is one the ended shell left running: nothing but the job names it the
// crew's. Real programs, the system's own jobs and the real holder. Windows only.

const WINDOWS_PROCESSES = pathToFileURL(
  resolve(__dirname, "../../placed/windowsProcesses.ts"),
).href;
const CALLER = pathToFileURL(resolve(__dirname, "../../../../tests/helpers/holderCaller.mjs")).href;
/** The holder looks at the crew's shells this often, and ends after 60 looks. */
const LOOK_MS = 2000;

const programs: ChildProcess[] = [];
const ends: (() => unknown)[] = [];
afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  for (const program of programs.splice(0)) program.kill();
});

/** A Node program running `source`, and the next line it prints. */
function start(source: string, ...args: string[]) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, ...args], {
    env: hostEnv(),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  programs.push(child);
  const line = async () => String((await once(child.stdout, "data"))[0]).trim();
  return { child, pid: child.pid as number, line };
}

it.skipIf(process.platform !== "win32")(
  "refuses a program an ended crew shell left running, with its service here and away, until the task closes",
  async () => {
    const dataDir = scratchDir("infinitary-holder-crew-");
    const folder = join(dataDir, SERVICE_HOLDERS);
    mkdirSync(folder, { recursive: true });
    const record = holderRecordPath(folder, "0badcafe");
    const holding = holdTerminals({
      folder,
      id: "0badcafe",
      build: "1.0.0",
      leaveMs: 60 * LOOK_MS,
    });
    ends.push(() => stopHolders(dataDir).then(() => holding));
    await expect.poll(() => existsSync(record)).toBe(true);

    // Asks with the holder's key each time a file tells it to, and says how many lines it heard.
    const asks = `
      const { existsSync, readFileSync, writeFileSync } = await import('node:fs');
      const { askHolder } = await import(process.argv[1]);
      const [, , record, files] = process.argv;
      for (let n = 1; ; n++) {
        while (!existsSync(files + '/ask-' + n)) await new Promise((r) => setTimeout(r, 50));
        const heard = await askHolder(JSON.parse(readFileSync(record, 'utf8')));
        writeFileSync(files + '/heard-' + n, heard.length + '.');
      }`;
    const shell = start(
      `import { spawn } from 'node:child_process';
      process.stdin.once('data', () => {
        const left = spawn(process.execPath, ['--input-type=module', '-e', ...process.argv.slice(1)],
          { detached: true, stdio: 'ignore', windowsHide: true });
        left.unref();
        console.log(left.pid);
        process.exit(0);
      });
      console.log('ready');`,
      asks,
      CALLER,
      record,
      dataDir,
    );
    expect(await shell.line()).toBe("ready");
    const maker = start(
      `const { WindowsJobs } = await import(process.argv[1]);
      const jobs = new WindowsJobs();
      console.log(jobs.lead(Number(process.argv[2])));
      setInterval(() => jobs.members(), 1000);`,
      WINDOWS_PROCESSES,
      String(shell.pid),
    );
    const started = await maker.line();
    expect(started).toMatch(/^win:\d+$/);

    const crew = new ShellGroups();
    const service = () => {
      const held = new HeldShells(folder, { build: "1.0.0", start: async () => {} }, crew);
      ends.push(() => held.dispose({ ends: false }));
      return held;
    };
    const first = service();
    await first.adopted();
    const shellEnded = crew.add(shell.pid, "task", started);
    const over = once(shell.child, "exit");
    const printed = shell.line();
    shell.child.stdin.write("go\n");
    const left = Number(await printed);
    ends.push(() => process.kill(left));
    await over;
    shellEnded();

    let asked = 0;
    const heard = async () => {
      const file = join(dataDir, `heard-${++asked}`);
      writeFileSync(join(dataDir, `ask-${asked}`), "");
      await expect
        .poll(() => existsSync(file) && readFileSync(file, "utf8"), { timeout: 20_000 })
        .toMatch(/\.$/);
      return Number.parseInt(readFileSync(file, "utf8"), 10);
    };
    const aLookLater = () => new Promise((later) => setTimeout(later, LOOK_MS + 500));

    // One line is the holder's greeting: no proof and no answer.
    expect(await heard()).toBe(1);
    await aLookLater();
    expect(await heard()).toBe(1);

    await first.dispose({ ends: false });
    const gone = once(maker.child, "exit");
    maker.child.kill();
    await gone;
    await aLookLater();
    expect(await heard()).toBe(1);

    // Back, the service closes the task: the same program is nobody's crew any more.
    await service().adopted();
    crew.forget("task");
    await expect.poll(heard, { timeout: 20_000 }).toBe(3);
  },
  90_000,
);
