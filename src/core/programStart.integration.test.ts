import { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { constants as system } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { GITHUB_CLI_TIMEOUT_MS, readGitHubCliToken } from "./forge/githubCli";
import { startProgram, startWithoutCopying } from "./programStart";
import { runGitProcess } from "./workspace/gitProcess";

const PAGE_BYTES = 4096;

/** How long a program waits that a case stops; none of them runs this long. */
const UNTIL_STOPPED = ["60"];

const { PATH } = process.env;

const folder = scratchDir("program-start-");
const at = (...names: string[]) => join(folder, ...names);

function plant(path: string, script: string, mode = 0o755): string {
  writeFileSync(path, script);
  chmodSync(path, mode);
  return path;
}

/** A script's words that say its own number and that of the program it started last. */
const SAY_NUMBERS = `echo $$ $! > ${at("said.new")}; mv ${at("said.new")} ${at("said")}`;

async function numbersSaid(): Promise<[own: number, started: number]> {
  const said = await vi.waitFor(() => readFileSync(at("said"), "utf8"));
  rmSync(at("said"));
  const [own = 0, started = 0] = said.split(" ").map(Number);
  return [own, started];
}

/** Two folders for PATH: the first holds a `tool` nobody may run, `link/..` is the second. */
function plantPrograms(): void {
  for (const name of ["first", "second"]) mkdirSync(at(name));
  plant(at("first", "tool"), "#!/bin/sh\necho first\n", 0o644);
  plant(at("second", "tool"), '#!/bin/sh\necho "second $0 $1"\n');
  plant(at("second", "plain"), 'echo "no program named: $1 $#"\n');
  mkdirSync(at("second", "inner"));
  symlinkSync(at("second", "inner"), at("link"));
  plant(at("tool"), "#!/bin/sh\necho beside the link\n");
  plant(
    at("gh"),
    `#!/bin/sh
case $4 in
  github.com) echo a_token ;;
  group) echo "in_group_$(cut -d " " -f 5 /proc/$$/stat)" ;;
  helped) sleep 60 & ${SAY_NUMBERS}; echo a_token ;;
  *) echo "no oauth token found for $4" >&2; exit 1 ;;
esac
`,
  );
}

/** A process's state, parent, group and session, from the system's record of it. */
function kin(pid: number) {
  const record = readFileSync(`/proc/${pid}/stat`, "utf8");
  const [state, parent, group, session] = record.slice(record.lastIndexOf(")") + 2).split(" ");
  return { state, parent: Number(parent), group: Number(group), session: Number(session) };
}

const runs = (pid: number) => {
  try {
    return kin(pid).state !== "Z";
  } catch {
    return false;
  }
};

/** What the app is told of a git run, its failure with all it carries. */
async function told(
  file: string,
  args: string[] = [],
  options: Partial<Parameters<typeof runGitProcess>[2]> = {},
) {
  try {
    return await runGitProcess(file, args, { env: { PATH }, maxBuffer: 1 << 20, ...options });
  } catch (error) {
    const { name, message } = error as Error;
    return { ...(error as Error), name, message };
  }
}

/**
 * What a program keeps from the start it had before, each read the same way
 * under both. Node's own answer is the expected one, so a Node update that
 * changes what callers see fails here.
 */
const kept: Record<string, () => Promise<unknown>> = {
  "its output, environment, folder and exit code": () =>
    Promise.all([
      told("sh", ["-c", 'echo "$WORD $(pwd)"'], { env: { PATH, WORD: "grün" } }),
      told("sh", ["-c", "echo out; echo err >&2; exit 3"]),
      told("env", [], { env: { PATH, ONLY: "this", LEFT_OUT: undefined } }),
      told("head", ["-c", "20000000", "/dev/zero"], { maxBuffer: 1 << 25 }),
    ]),

  "the search for its program": () => {
    const env = { PATH: `${at("first")}:${at("second")}:${PATH}` };
    return Promise.all([
      told("tool", ["x"], { env }),
      told("plain", ["x y"], { env }),
      told("tool", ["x"], { env: { PATH: `${at("link")}/..:/bin` } }),
      told(at("second", "tool"), ["x"]),
      told("/bin/echo", ["x"], { env: {} }),
    ]);
  },

  "the failure of a program that cannot run": () =>
    Promise.all([
      told("no-such-program", ["x"]),
      told(at("no-such-program")),
      told("tool", ["x"], { env: { PATH: at("first") } }),
      told(at("first", "tool")),
      told(folder),
      told("true", ["x".repeat(200_000)]),
      told("true", ["a\0b"]),
    ]),

  "the signals it starts with and the ones that end it": () =>
    Promise.all([
      told("grep", ["-E", "Sig(Blk|Ign|Cgt)", "/proc/self/status"]),
      ...["INT", "ABRT", "PIPE", "USR2", "IO", "KILL"].map((signal) =>
        told("sh", ["-c", `kill -${signal} $$; echo survived`]),
      ),
    ]),

  "its time limit, its cancellation and the most it may say": () => {
    const asked = new AbortController();
    const stopped = told("sleep", UNTIL_STOPPED, { signal: asked.signal });
    asked.abort("no longer needed");
    return Promise.all([
      stopped,
      told("sleep", UNTIL_STOPPED, { timeoutMs: 20 }),
      told("sleep", UNTIL_STOPPED, { signal: AbortSignal.abort() }),
      told("head", ["-c", "5000", "/dev/zero"], { maxBuffer: 100 }),
      told("sh", ["-c", "head -c 5000 /dev/zero >&2"], { maxBuffer: 100 }),
    ]);
  },

  "the streams it has, and no other descriptor": () =>
    Promise.all([
      told("sh", ["-c", "for fd in 0 1 2; do readlink /proc/self/fd/$fd | cut -d: -f1; done"]),
      told("ls", ["/proc/self/fd"]),
      told("grep", ["flags", "/proc/self/fdinfo/0", "/proc/self/fdinfo/1"]),
      // Its input stays open and empty for as long as it runs.
      told("timeout", ["0.1", "cat"]),
    ]),

  "its place among processes, and what a stop ends": async () => {
    const places: unknown[] = [];
    for (const stopAlone of [false, true]) {
      const asked = new AbortController();
      const script = `sleep 60 & ${SAY_NUMBERS}; wait`;
      const run = told("sh", ["-c", script], { signal: asked.signal, stopAlone });
      const [outer, inner] = await numbersSaid();
      const { parent, group, session } = kin(outer);
      const place = {
        ours: parent === process.pid,
        sharesGroup: group === kin(process.pid).group,
        leads: group === outer && session === outer && kin(inner).group === outer,
      };
      asked.abort();
      const { name } = (await run) as Error;
      if (stopAlone) process.kill(inner);
      await vi.waitUntil(() => !runs(inner));
      places.push({ ...place, name });
    }
    return places;
  },

  "its own exit among many, while another still runs": async () => {
    const asked = new AbortController();
    const other = told("sleep", UNTIL_STOPPED, { signal: asked.signal });
    const ends = Array.from({ length: 60 }, (_, code) => told("sh", ["-c", `exit ${code}`]));
    const all = await Promise.all(ends);
    asked.abort();
    return [...all, await other];
  },

  "what GitHub CLI answers": () =>
    Promise.all([
      readGitHubCliToken(at("gh"), "github.com", { PATH }),
      readGitHubCliToken(at("gh"), "github.corp.example", { PATH }),
      readGitHubCliToken(at("no-such-program"), "github.com", { PATH }),
    ]),
};

/** Loads the module afresh, as a start of the app does, with `library` in koffi's place. */
async function loadWith(library: () => object) {
  const heard = process.listeners("SIGCHLD");
  vi.resetModules();
  vi.doMock("koffi", library);
  onTestFinished(() => {
    vi.doUnmock("koffi");
    vi.resetModules();
    for (const listener of process.listeners("SIGCHLD"))
      if (!heard.includes(listener)) process.off("SIGCHLD", listener);
  });
  const loaded = await import("./programStart");
  await loaded.startWithoutCopying();
  return loaded.startProgram;
}

const starts = { env: { PATH }, detached: false };

/** Starts a program that says a word, and whether Node started it. */
async function saying(start: typeof startProgram) {
  const program = start("sh", ["-c", "echo said; exit 3"], starts);
  const output: Buffer[] = [];
  program.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
  program.stderr?.resume();
  const end = await new Promise((closed) => program.once("close", (...how) => closed(how)));
  return { byNode: program instanceof ChildProcess, output: String(Buffer.concat(output)), end };
}

const descriptors = () => readdirSync("/proc/self/fd").length;

// The main thread stood still for each git the app started on Linux, as long
// as the kernel took to copy the app's page tables. Started another way, a
// program must be to the app what it was before.
describe.runIf(process.platform === "linux")("git and GitHub CLI started on Linux", () => {
  const nodes = new Map<string, unknown>();

  beforeAll(async () => {
    plantPrograms();
    for (const [name, see] of Object.entries(kept)) nodes.set(name, await see());
    await startWithoutCopying();
  });

  // Copying a process write-protects each of its pages, so a copy costs one
  // fault for each page written again, however fast or busy the computer is.
  it.each<[string, () => Promise<unknown>]>([
    ["git", () => runGitProcess("git", ["--version"], { env: { PATH }, maxBuffer: 1 << 20 })],
    ["GitHub CLI", () => readGitHubCliToken(at("gh"), "github.com", { PATH })],
  ])("starts %s without copying this process", async (_, start) => {
    const pages = 16_384;
    const memory = Buffer.alloc(pages * PAGE_BYTES);
    const write = () => {
      for (let place = 0; place < memory.length; place += PAGE_BYTES)
        memory[place] = (memory[place] ?? 0) + 1;
    };
    write();
    const ended = start();
    const before = process.resourceUsage().minorPageFault;
    write();
    const faults = process.resourceUsage().minorPageFault - before;
    await ended;
    expect(faults).toBeLessThan(pages / 4);
  });

  it.each(Object.entries(kept))("keeps %s", async (name, see) => {
    expect(await see()).toEqual(nodes.get(name));
  });

  // Such a start fails before the program has its streams.
  it("tells a start refused for want of descriptors, as Node does", async () => {
    const { default: koffi } = await import("koffi");
    const libc = koffi.load("libc.so.6");
    const read = libc.func("int getrlimit(int resource, void *limit)");
    const set = libc.func("int setrlimit(int resource, void *limit)");
    const RLIMIT_NOFILE = 7;
    const [own, none] = [new BigUint64Array(2), new BigUint64Array(2)];
    read(RLIMIT_NOFILE, own);
    // Those open stay, and the highest allowed ends while the case runs.
    none.set([3n, own[1] ?? 0n]);
    set(RLIMIT_NOFILE, none);
    const answers = Promise.all([
      told("true"),
      readGitHubCliToken(at("gh"), "github.com", { PATH }),
    ]).finally(() => set(RLIMIT_NOFILE, own));
    expect(await answers).toMatchObject([
      { code: "EMFILE" },
      { problem: "failed", reason: "GitHub CLI exited with EMFILE" },
    ]);
  });

  // A stop ends GitHub CLI alone, so it leads no group a stop could end.
  it("keeps GitHub CLI in the app's own group", async () => {
    const { group } = kin(process.pid);
    const answered = await readGitHubCliToken(at("gh"), "group", { PATH });
    expect(answered).toEqual({ token: `in_group_${group}` });
  });

  // A helper left running holds the output of the program that started it
  // open, so only the limit ends that run, and by then the program's number
  // may be another one's.
  it.each<[string, () => Promise<unknown>, unknown]>([
    ["GitHub CLI", () => readGitHubCliToken(at("gh"), "helped", { PATH }), { token: "a_token" }],
    [
      "git",
      () => told(at("gh"), ["", "", "", "helped"], { timeoutMs: GITHUB_CLI_TIMEOUT_MS }),
      "a_token\n",
    ],
  ])("gives at its limit what %s said before a helper outlived it", async (_, run, said) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const signals = vi.spyOn(process, "kill");
    onTestFinished(() => {
      vi.useRealTimers();
      signals.mockRestore();
    });
    const answer = run();
    const [own, helper] = await numbersSaid();
    onTestFinished(() => {
      process.kill(helper);
    });
    await vi.waitUntil(() => !existsSync(`/proc/${own}`));
    vi.advanceTimersByTime(GITHUB_CLI_TIMEOUT_MS);
    expect(await answer).toEqual(said);
    expect(signals).not.toHaveBeenCalled();
  });

  // The system may give a number to another program once an exit is read, and
  // the exits of programs that end together are read in one go.
  it("is sent no signal once its exit was read", async () => {
    const programs = [1, 2].map(() => startProgram("true", [], starts));
    const signals = vi.spyOn(process, "kill");
    onTestFinished(() => signals.mockRestore());
    for (const { stdout, stderr } of programs)
      for (const stream of [stdout, stderr]) stream?.resume();
    await Promise.all(programs.map((program) => once(program as never, "close")));
    expect(programs.map((program) => program.kill("SIGKILL"))).toEqual([false, false]);
    expect(signals).not.toHaveBeenCalled();
  });

  it("is started by Node where the native library does not load", async () => {
    const start = await loadWith(() => {
      throw new Error("Cannot find the native Koffi module");
    });
    expect(await saying(start)).toEqual({ byNode: true, output: "said\n", end: [3, null] });
  });

  // A program must not run on the app's own streams, or with its signals or
  // session, because the ones it was to have could not be set.
  it.each([
    ...["posix_spawnattr_init", "posix_spawnattr_setflags"],
    ...["posix_spawnattr_setsigdefault", "posix_spawnattr_setsigmask"],
    ...["posix_spawn_file_actions_init", "posix_spawn_file_actions_adddup2"],
    ...["socketpair", "posix_spawn"],
  ])("is started by Node where %s is refused", async (call) => {
    const { default: koffi } = await import("koffi");
    const load = (name: string) => {
      const library = koffi.load(name);
      const func = (declared: string) =>
        declared.includes(` ${call}(`) ? () => system.errno.ENOMEM : library.func(declared);
      return { func };
    };
    const start = await loadWith(() => ({ default: { load } }));
    const before = descriptors();
    const all = Promise.all(Array.from({ length: 10 }, () => saying(start)));
    for (const said of await all)
      expect(said).toEqual({ byNode: true, output: "said\n", end: [3, null] });
    expect(descriptors() - before).toBeLessThan(10);
  });

  it("leaves no descriptor behind once it ended", async () => {
    expect(await saying(startProgram)).toEqual({
      ...{ byNode: false, output: "said\n" },
      end: [3, null],
    });
    const before = descriptors();
    await Promise.all(Array.from({ length: 10 }, () => saying(startProgram)));
    // The test runner opens and ends its own meanwhile, one at a time.
    expect(descriptors() - before).toBeLessThan(10);
  });
});
