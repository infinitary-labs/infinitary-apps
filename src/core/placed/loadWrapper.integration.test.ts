import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { buildLoadSupervisor } from "../../../scripts/build-load-supervisor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";

vi.setConfig({ testTimeout: 35_000 });

const bin = resolve(__dirname, "../../../resources/axi-bin");
beforeAll(() => buildLoadSupervisor(), 60_000);

/**
 * The real wrapper and native supervisor laid out as the app packages them, behind a launcher
 * stand-in whose claim runs `claim`, a shell command that prints the line's answer.
 */
function standInWrapper(dir: string, claim: string): string {
  const packagedBin = join(dir, "resources/axi-bin");
  mkdirSync(packagedBin, { recursive: true });
  cpSync(join(bin, "infinitary-load-run"), join(packagedBin, "infinitary-load-run"));
  writeFileSync(
    join(packagedBin, "infinitary-load-axi"),
    `#!/bin/sh\ncase $1 in claim) ${claim} ;; esac\n`,
    { mode: 0o755 },
  );
  mkdirSync(join(dir, "resources/load-bin"));
  cpSync(
    resolve(bin, "../../vendor/load-bin/infinitary-load-supervisor"),
    join(dir, "resources/load-bin/infinitary-load-supervisor"),
  );
  return join(packagedBin, "infinitary-load-run");
}

/**
 * INF-10643: before `_session` moved POSIX launches into `infinitary-load-supervisor` (#2887),
 * bash job control moved the waiting child into a group of its own from both sides of the fork,
 * and on macOS the child's side could lose that race (about one run in 75 on a Mac mini) and
 * print "child setpgid (N to N): Operation not permitted" on the caller's error output; job
 * control now remains only for Windows or when the native supervisor is absent.
 * Fixture: the real wrapper and native supervisor, behind a launcher stand-in that admits every
 * claim at once, run 400 times in parallel to guard session launch, descriptor inheritance,
 * clean error output, and quick-exit status preservation (INF-10840, where a pending started
 * signal as bash reaps a quick run ended 255 or 127).
 * Failure: any run whose error output is not the program's own, whose program loses the
 * caller's descriptor 3 or gains an extra descriptor 4, or whose exit status is not the
 * program's own 0.
 */
describe("the load wrapper's fork into a group of its own", () => {
  it("leaves the caller's error output and descriptors to the program, run after run", async () => {
    const dir = scratchDir("infinitary-load-fork-");
    const wrapper = standInWrapper(dir, "printf 'state: running\\nhold: stand-in\\n'");
    const program = "echo said >&2; echo three >&3; if (: >&4) 2>/dev/null; then echo four >&3; fi";
    const runOnce = () =>
      new Promise<{ code: number | null; output: string; errors: string; extra: string }>(
        (done, fail) => {
          const child = spawn(
            "/bin/bash",
            [
              wrapper,
              ...["run", "--processors", "1", "--memory-mib", "64", "--", "/bin/sh", "-c", program],
            ],
            {
              cwd: dir,
              env: hostEnv({ INFINITARY_LOAD_HOLD: "" }),
              stdio: ["ignore", "pipe", "pipe", "pipe"],
            },
          );
          const [, output, errors, extra] = child.stdio;
          if (!output || !errors || !extra) throw new Error("spawn opened fewer pipes than asked");
          const read = { output: "", errors: "", extra: "" };
          output.on("data", (chunk) => {
            read.output += chunk;
          });
          errors.on("data", (chunk) => {
            read.errors += chunk;
          });
          extra.on("data", (chunk) => {
            read.extra += chunk;
          });
          child.once("error", fail);
          child.once("close", (code) => done({ code, ...read }));
        },
      );
    const runs: Awaited<ReturnType<typeof runOnce>>[] = [];
    let started = 0;
    // Eight at a time: on a Mac the race came about as often in parallel as one run at a time.
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        while (started < 400) {
          started += 1;
          runs.push(await runOnce());
        }
      }),
    );
    expect(runs).toHaveLength(400);
    // Every differing run, not only the first, so a failure says how often the race came.
    expect(
      runs.filter(
        (run) =>
          !(
            run.code === 0 &&
            run.output === "" &&
            run.errors === "said\n" &&
            run.extra === "three\n"
          ),
      ),
    ).toEqual([]);
  });
});

/**
 * INF-10840: the outer wrapper takes its group's started signal in bash's wait builtin, which
 * runs a trap by jumping out of its child bookkeeping, so a signal still pending as that wait
 * reaps a quick run lost the program's status: one of 400 runs on a hosted Linux runner ended
 * 255. So the group starts its program only once the outer wrapper has answered the signal.
 * Fixture: the real wrapper and native supervisor behind a launcher stand-in whose claim waits
 * for the test, which stops the outer wrapper before admission, as a busy computer leaves it
 * unscheduled, and continues it two seconds after the claim's answer.
 * Failure: the program starts while the outer wrapper is stopped, or the run ends with any
 * status or error output but the program's own.
 */
describe("the load wrapper's started signal", () => {
  it("starts the program only once the outer wrapper has taken the signal", async () => {
    const dir = scratchDir("infinitary-load-started-");
    const marks = {
      STAND_IN_ASKED: join(dir, "asked"),
      STAND_IN_GO: join(dir, "go"),
      STAND_IN_ANSWERED: join(dir, "answered"),
      STAND_IN_STARTED: join(dir, "started"),
    };
    const wrapper = standInWrapper(
      dir,
      `: > "$STAND_IN_ASKED"; while [ ! -e "$STAND_IN_GO" ]; do sleep 0.05; done; : > "$STAND_IN_ANSWERED"; printf 'state: running\\nhold: stand-in\\n'`,
    );
    const child = spawn(
      "/bin/bash",
      [
        wrapper,
        ...["run", "--processors", "1", "--memory-mib", "64", "--", "/bin/sh", "-c"],
        ': > "$STAND_IN_STARTED"; echo said >&2; exit 7',
      ],
      { cwd: dir, env: hostEnv({ INFINITARY_LOAD_HOLD: "", ...marks }), stdio: "pipe" },
    );
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const ended = once(child, "exit").then(([code]) => code as number | null);
    const pid = child.pid;
    if (pid === undefined) throw new Error("the wrapper did not start");
    let stopped = false;
    try {
      await vi.waitFor(() => expect(existsSync(marks.STAND_IN_ASKED)).toBe(true), {
        timeout: 10_000,
      });
      process.kill(pid, "SIGSTOP");
      stopped = true;
      writeFileSync(marks.STAND_IN_GO, "");
      await vi.waitFor(() => expect(existsSync(marks.STAND_IN_ANSWERED)).toBe(true), {
        timeout: 10_000,
      });
      await new Promise((settle) => setTimeout(settle, 2_000));
      expect(existsSync(marks.STAND_IN_STARTED)).toBe(false);
    } finally {
      // A failed step still lets the run end rather than leave its claim waiting for the test.
      writeFileSync(marks.STAND_IN_GO, "");
      if (stopped) process.kill(pid, "SIGCONT");
    }
    expect(await ended).toBe(7);
    expect(existsSync(marks.STAND_IN_STARTED)).toBe(true);
    expect(errors).toBe("said\n");
  });
});

/**
 * INF-17029: a run ended by pkill on its command text ended 255, with no line saying a signal
 * ended it, in one batch run's Linux tests. The signal reaches the outer wrapper and the run
 * together, and on Linux bash's wait can collect the ended run and then jump out to its trap
 * before it saves the status. So such a run ends with the signal's own status, and any other
 * run a signal reaches still ends with its program's.
 * Fixture: the real wrapper and native supervisor behind a launcher stand-in that admits every
 * claim. The first case leaves the outer wrapper at idle priority on a processor busy programs
 * hold, as a busy computer leaves it unscheduled inside its wait. Stopping it instead would
 * interrupt that wait and lose nothing. The scheduler may still run it between the signal and the
 * run's end, so only rounds where its switch count stood still from before the signal until the
 * run had ended are judged; on hosted Linux runners main's wrapper ended 255 in all 100 rounds
 * held off its processor by a real-time program. The second case holds the wrapper at the line
 * after its interrupted wait, where a run that ends still has its status.
 * Failure: a signalled run whose status bash lost ends 255 or unsaid, or a program that catches
 * the signal and exits with its own status is reported as ended by the signal.
 */
describe("the load wrapper's status after an outside signal", () => {
  // Every signal the outer wrapper passes on, with a shell's status for a program it ends.
  const SIGNALS = [
    { name: "HUP", status: 129 },
    { name: "INT", status: 130 },
    { name: "TERM", status: 143 },
  ] as const;

  function signalled(program: string, env: Record<string, string> = {}) {
    const dir = scratchDir("infinitary-load-signalled-");
    const wrapper = standInWrapper(dir, "printf 'state: running\\nhold: stand-in\\n'");
    const mark = `signalled-mark-${process.pid}-${Date.now()}`;
    const child = spawn(
      "/bin/bash",
      [
        wrapper,
        ...["run", "--processors", "1", "--memory-mib", "64", "--", process.execPath, "-e"],
        `${program};console.log(process.ppid);process.stdin.resume();process.stdin.on('end',()=>process.exit(0))`,
        mark,
      ],
      { cwd: dir, env: hostEnv({ INFINITARY_LOAD_HOLD: "", ...env }), stdio: "pipe" },
    );
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const ended = once(child, "exit").then(([code]) => code as number | null);
    return {
      child,
      mark,
      ended,
      errors: () => errors,
      /** The run's group leader, the supervisor, once its program is ready. */
      leader: async () => {
        await expect.poll(() => output, { timeout: 10_000 }).toMatch(/^\d+\n$/);
        return Number(output);
      },
    };
  }

  // Linux alone collects the ended run in a wait its signal then interrupts, and alone has these
  // scheduling commands.
  it.runIf(process.platform === "linux").each(SIGNALS)(
    "ends with the signal's status and says so when $name and the run's end reach the wrapper together",
    async ({ name, status }) => {
      const exec = promisify(execFile);
      const cpu = /^Cpus_allowed_list:\s*(\d+)/m.exec(
        readFileSync("/proc/self/status", "utf8"),
      )?.[1];
      if (cpu === undefined) throw new Error("no processor to share");
      const judged: { code: number | null; errors: string }[] = [];
      for (let round = 0; round < 40 && judged.length < 3; round++) {
        const run = signalled("");
        const busy: ReturnType<typeof spawn>[] = [];
        try {
          const leader = await run.leader();
          const outer = String(run.child.pid);
          const switches = () =>
            readFileSync(`/proc/${outer}/status`, "utf8").match(
              /^\w*voluntary_ctxt_switches:.*$/gm,
            );
          await exec("taskset", ["-cp", cpu, outer]);
          await exec("chrt", ["--idle", "-p", "0", outer]);
          for (let each = 0; each < 4; each++) {
            const program = spawn(
              "taskset",
              ["-c", cpu, "/bin/bash", "-c", "echo busy; while :; do :; done"],
              { stdio: ["ignore", "pipe", "inherit"] },
            );
            busy.push(program);
            if (program.stdout) await once(program.stdout, "data");
          }
          const before = switches();
          await exec("pkill", [`-${name}`, "-f", run.mark]);
          // An ended leader stays listed as exited until the wrapper collects it.
          let held = false;
          await expect
            .poll(
              () => {
                if (!existsSync(`/proc/${leader}`)) return true;
                const exited = /^State:\s*Z/m.test(readFileSync(`/proc/${leader}/status`, "utf8"));
                held = exited && isDeepStrictEqual(switches(), before);
                return exited;
              },
              { timeout: 10_000, interval: 5 },
            )
            .toBe(true);
          for (const program of busy) program.kill("SIGKILL");
          const code = await run.ended;
          if (held) judged.push({ code, errors: run.errors() });
        } finally {
          for (const program of busy) program.kill("SIGKILL");
          run.child.stdin.end();
          await run.ended;
        }
      }
      expect(judged).toEqual(
        Array.from({ length: 3 }, () => ({
          code: status,
          errors: `ended: signal ${name} from outside the program ended this run after its program started\n`,
        })),
      );
    },
  );

  it.each(SIGNALS)("keeps the program's own status when it catches $name", async ({ name }) => {
    // Bash runs this file first, so the outer wrapper pauses between its interrupted wait and
    // its look at whether the run still lives: the run ends there with its status still kept.
    const hook = join(scratchDir("infinitary-load-gap-"), "hook");
    writeFileSync(
      hook,
      `trap 'case $stopped:$BASH_COMMAND in ?*:"kill -0 \\"\\$child\\""*) sleep 1 ;; esac' DEBUG\n`,
    );
    const run = signalled(`process.on('SIG${name}',()=>process.exit(7))`, { BASH_ENV: hook });
    try {
      await run.leader();
      run.child.kill(`SIG${name}`);
      expect(await run.ended).toBe(7);
      expect(run.errors()).toBe("");
    } finally {
      run.child.stdin.end();
      await run.ended;
    }
  });
});

/**
 * Issue #2887: under Antigravity (or any caller with a controlling PTY),
 * infinitary-load-run previously kept the backgrounded run group in the caller's session with
 * the controlling PTY on stdin/stdout/stderr, so any program touching the terminal (such as
 * pytest importing readline, ffmpeg, ora, or opening /dev/tty) stopped the whole group with
 * SIGTTOU or SIGTTIN.
 * Fixture: the real wrapper and compiled native supervisor behind a stand-in launcher, run
 * inside a real controlling PTY allocated by python3, both from the PTY's foreground group and
 * from a background process group, plus a run with piped stdin and a PTY stdout/stderr.
 * Failure: the payload stops (state T / timeout) on tcsetattr, readline, /dev/tty, stdin read
 * or TOSTOP output; loses its exit code or output; or loses piped stdin.
 */
describe("the load wrapper's terminal isolation", () => {
  const PTY_HARNESS = `
import errno, fcntl, json, os, pty, select, signal, subprocess, sys, termios, time

mode = sys.argv[1]
wrapper = sys.argv[2]
payload = sys.argv[3]
deadline_s = float(sys.argv[4])

master, slave = pty.openpty()
if mode == "foreground-tostop":
    attrs = termios.tcgetattr(slave)
    attrs[3] |= termios.TOSTOP
    termios.tcsetattr(slave, termios.TCSANOW, attrs)

cmd = ["/bin/bash", wrapper, "run", "--processors", "1", "--memory-mib", "64", "--", sys.executable, "-c", payload]
stdin_pipe_r = stdin_pipe_w = None
if mode == "piped-stdin":
    stdin_pipe_r, stdin_pipe_w = os.pipe()
    os.write(stdin_pipe_w, b"from-pipe\\n")
    os.close(stdin_pipe_w)
    stdin_pipe_w = None

# Launch a session leader on the PTY so the wrapper runs with a real controlling terminal.
driver = """
import fcntl, os, signal, subprocess, sys, termios
mode = sys.argv[1]
cmd = sys.argv[2:]
os.setsid()
fcntl.ioctl(1, termios.TIOCSCTTY, 0)
if mode == "background":
    p = subprocess.Popen(cmd, preexec_fn=lambda: os.setpgid(0, 0))
    sys.exit(p.wait())
else:
    os.execv(cmd[0], cmd)
"""

proc = subprocess.Popen(
    [sys.executable, "-c", driver, mode, *cmd],
    stdin=stdin_pipe_r if stdin_pipe_r is not None else slave,
    stdout=slave,
    stderr=slave,
    close_fds=True,
)
os.close(slave)
if stdin_pipe_r is not None:
    os.close(stdin_pipe_r)

out = bytearray()
deadline = time.monotonic() + deadline_s
timed_out = False
while True:
    rc = proc.poll()
    remaining = deadline - time.monotonic()
    if rc is None and remaining <= 0:
        timed_out = True
        break
    wait_s = 0.05 if rc is not None else min(0.05, max(0.0, remaining))
    r, _, _ = select.select([master], [], [], wait_s)
    if r:
        try:
            chunk = os.read(master, 4096)
            if chunk:
                out.extend(chunk)
                continue
        except OSError:
            pass
    if rc is not None:
        break

stuck_states = []
if timed_out:
    try:
        ps_out = subprocess.check_output(["ps", "-axo", "pid=,ppid=,pgid=,stat=,comm="]).decode()
        # Collect descendants of proc.pid to report stopped states cleanly.
        rows = []
        for line in ps_out.splitlines():
            parts = line.split(None, 4)
            if len(parts) == 5:
                rows.append((int(parts[0]), int(parts[1]), int(parts[2]), parts[3], parts[4]))
        tree = {proc.pid}
        changed = True
        while changed:
            changed = False
            for pid, ppid, *_ in rows:
                if ppid in tree and pid not in tree:
                    tree.add(pid)
                    changed = True
        for pid, ppid, pgid, stat, comm in rows:
            if pid in tree:
                stuck_states.append({"pid": pid, "pgid": pgid, "stat": stat, "comm": comm})
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
    except Exception:
        pass
    try:
        proc.kill()
    except OSError:
        pass
    rc = proc.wait()

os.close(master)
print(json.dumps({"rc": rc, "timedOut": timed_out, "output": out.decode("utf-8", "replace"), "stuck": stuck_states}))
`;

  const TOUCH_TERMINAL_PAYLOAD = `
import errno, json, os, readline, subprocess, sys, termios

stdin_tty = os.isatty(0)
stdin_data = sys.stdin.read()

# Touch terminal settings on stdout (a PTY) and try opening /dev/tty.
attrs = termios.tcgetattr(1)
termios.tcsetattr(1, termios.TCSANOW, attrs)
tty_err = None
try:
    fd = os.open("/dev/tty", os.O_RDWR)
    os.close(fd)
except OSError as exc:
    tty_err = exc.errno

# Mirror timeout/subshell behavior: a child in its own sub-pgrp also touches the terminal.
sub_code = "import readline, termios; termios.tcsetattr(1, termios.TCSANOW, termios.tcgetattr(1))"
sub = subprocess.run([sys.executable, "-c", sub_code], preexec_fn=lambda: os.setpgid(0, 0))

sys.stderr.write("err-ok\\n")
sys.stderr.flush()
sys.stdout.write("RESULT:" + json.dumps({
    "stdinTty": stdin_tty,
    "stdinData": stdin_data,
    "ttyEnxio": tty_err == errno.ENXIO,
    "subRc": sub.returncode,
}) + "\\n")
sys.stdout.flush()
sys.exit(7)
`;

  function runPtyHarness(mode: string, payload: string) {
    const dir = scratchDir(`infinitary-load-pty-${mode}-`);
    const wrapper = standInWrapper(dir, "printf 'state: running\\nhold: stand-in\\n'");
    const exec = promisify(execFile);
    return exec("python3", ["-c", PTY_HARNESS, mode, wrapper, payload, "10"], {
      cwd: dir,
      env: hostEnv({ INFINITARY_LOAD_HOLD: "" }),
      timeout: 25_000,
    }).then(
      ({ stdout }) =>
        JSON.parse(stdout.trim()) as {
          rc: number | null;
          timedOut: boolean;
          output: string;
          stuck: { pid: number; pgid: number; stat: string; comm: string }[];
        },
    );
  }

  it.each(["foreground-tostop", "background"] as const)(
    "runs a program touching its terminal without stopping (%s)",
    async (mode) => {
      const res = await runPtyHarness(mode, TOUCH_TERMINAL_PAYLOAD);
      expect(res.timedOut, `hung with stuck processes: ${JSON.stringify(res.stuck)}`).toBe(false);
      expect(res.rc).toBe(7);
      expect(res.output).toContain("err-ok");
      const match = /RESULT:(\{[^\r\n]+\})/.exec(res.output);
      expect(match?.[1]).toBeDefined();
      expect(JSON.parse(match?.[1] ?? "{}")).toEqual({
        stdinTty: false,
        stdinData: "",
        ttyEnxio: true,
        subRc: 0,
      });
    },
  );

  it("keeps piped stdin while detaching a controlling PTY on stdout and stderr", async () => {
    const res = await runPtyHarness("piped-stdin", TOUCH_TERMINAL_PAYLOAD);
    expect(res.timedOut, `hung with stuck processes: ${JSON.stringify(res.stuck)}`).toBe(false);
    expect(res.rc).toBe(7);
    expect(res.output).toContain("err-ok");
    const match = /RESULT:(\{[^\r\n]+\})/.exec(res.output);
    expect(match?.[1]).toBeDefined();
    expect(JSON.parse(match?.[1] ?? "{}")).toEqual({
      stdinTty: false,
      stdinData: "from-pipe\n",
      ttyEnxio: true,
      subRc: 0,
    });
  });

  // Issue #2887: a wrapper like `timeout` moves into a child process group and ignores
  // SIGTTIN/SIGTTOU while its child keeps default handlers and touches the terminal; without
  // session isolation the supervisor and wrapper sleep (S) while only the child stops (T).
  it("runs a child in a sub-group touching its terminal while its wrapper ignores SIGTTOU", async () => {
    const subGroupPayload = `
import signal, subprocess, sys
signal.signal(signal.SIGTTOU, signal.SIG_IGN)
signal.signal(signal.SIGTTIN, signal.SIG_IGN)
child_code = "import readline, termios; termios.tcsetattr(1, termios.TCSANOW, termios.tcgetattr(1)); print('SUB_OK')"
def child_setup():
    os.setpgid(0, 0)
    signal.signal(signal.SIGTTOU, signal.SIG_DFL)
    signal.signal(signal.SIGTTIN, signal.SIG_DFL)
import os
p = subprocess.run([sys.executable, "-c", child_code], preexec_fn=child_setup)
sys.exit(p.returncode)
`;
    const res = await runPtyHarness("foreground-tostop", subGroupPayload);
    expect(res.timedOut, `hung with stuck processes: ${JSON.stringify(res.stuck)}`).toBe(false);
    expect(res.rc).toBe(0);
    expect(res.output).toContain("SUB_OK");
  });

  // Issue #2887: without job control, bash starts the asynchronous child with SIGINT ignored,
  // so an interrupt arriving before `_session` calls setsid() would be lost if the outer wrapper
  // forwarded SIGINT to the child alone. Fixture: a single-process perl shim preserving SIG_IGN
  // for 1.5 s before execing the real supervisor. Failure: the interrupt is dropped and the
  // payload runs, or the run ends with any status/message other than 130 / INT while waiting.
  it("keeps a SIGINT that arrives before the native supervisor creates its session", async () => {
    const dir = scratchDir("infinitary-load-slow-sup-");
    const wrapper = standInWrapper(dir, "printf 'state: running\\nhold: stand-in\\n'");
    const supervisor = join(dir, "resources/load-bin/infinitary-load-supervisor");
    const realSupervisor = `${supervisor}.real`;
    renameSync(supervisor, realSupervisor);
    writeFileSync(
      supervisor,
      [
        "#!/usr/bin/env perl",
        "use strict;",
        "use warnings;",
        'open my $f, ">", $ENV{STAND_IN_SUP_STARTED} or die "open: $!";',
        "close $f;",
        "select undef, undef, undef, 1.5;",
        'exec $ENV{STAND_IN_REAL_SUPERVISOR}, @ARGV or die "exec: $!";',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const marks = {
      STAND_IN_SUP_STARTED: join(dir, "sup-started"),
      STAND_IN_REAL_SUPERVISOR: realSupervisor,
      STAND_IN_STARTED: join(dir, "payload-started"),
    };
    const child = spawn(
      "/bin/bash",
      [
        wrapper,
        ...["run", "--processors", "1", "--memory-mib", "64", "--", "/bin/sh", "-c"],
        ': > "$STAND_IN_STARTED"; exit 7',
      ],
      { cwd: dir, env: hostEnv({ INFINITARY_LOAD_HOLD: "", ...marks }), stdio: "pipe" },
    );
    let errors = "";
    child.stderr.on("data", (chunk) => {
      errors += chunk;
    });
    const ended = once(child, "exit").then(([code]) => code as number | null);
    const pid = child.pid;
    if (pid === undefined) throw new Error("the wrapper did not start");
    let finished = false;
    try {
      await vi.waitFor(() => expect(existsSync(marks.STAND_IN_SUP_STARTED)).toBe(true), {
        timeout: 10_000,
      });
      process.kill(pid, "SIGINT");
      const code = await ended;
      finished = true;
      expect(code).toBe(130);
      expect(existsSync(marks.STAND_IN_STARTED)).toBe(false);
      expect(errors).toBe(
        "ended: signal INT from outside the program ended this run while it waited in line; its program never started\n",
      );
    } finally {
      if (!finished) {
        child.kill("SIGTERM");
        await ended;
      }
    }
  });
});
