import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type CaptureRequest,
  captureAttribution,
  captureContext,
  captureResult,
} from "../../../tests/helpers/captureLogLines";
import type { ProcessReading } from "../placed/processResources";
import { ANSWER_WAIT_MS, CaptureWatch, NAMING_LIMIT_MS } from "./captureWatch";

// INF-17679: "a program a crewmate runs cannot open the microphone on the
// strength of the permission a person gave Infinitary for dictation and calls,
// or the app names it and stops it at once", and the app's own dictation and
// calls are left alone. Every case below runs on the real watch.

const APP = 4100;
const OTHER_APP = 9100;
const BUNDLE = "/Applications/Infinitary.app/";
const HELPER = `${BUNDLE}Contents/Frameworks/Infinitary Helper.app/Contents/MacOS/Infinitary Helper`;

const row = (pid: number, parent: number): ProcessReading => ({
  pid,
  parent,
  group: pid,
  started: "Thu Dec 24 10:00:00 2026",
  residentBytes: 1024,
});
const TABLE = [
  row(APP, 1),
  row(4201, APP), // a crewmate's shell
  row(4202, 4201), // a recorder under it
  row(4203, 1), // a recorder left behind by its shell
  row(4204, 4201), // the app's own file, run under a crewmate's shell
  row(4205, APP), // a crewmate's shell that became the app's own file
  row(4300, APP), // the app's own helper
  row(4400, APP), // the task browser's Chrome
  row(4401, 4400), // the helper Chrome opens a device in
];

/** `crew` programs are stopped; `own` programs are the app's or the person's and go on. */
const PROGRAMS = [
  { name: "recorder", pid: 4202, path: "/opt/example/bin/recorder", side: "crew" },
  { name: "left behind", pid: 4203, path: "/opt/example/recorder", side: "crew" },
  { name: "app's file under a shell", pid: 4204, path: HELPER, side: "crew" },
  { name: "app's file as a shell", pid: 4205, path: HELPER, side: "crew" },
  { name: "app's helper", pid: 4300, path: HELPER, side: "own" },
  { name: "app itself", pid: APP, path: `${BUNDLE}Contents/MacOS/Infinitary`, side: "own" },
  { name: "allowed site", pid: 4401, path: "/opt/example/Chrome Helper", side: "own" },
] as const;
const OWNERS: Record<number, string> = { 4202: "task-a", 4203: "task-b", 4205: "task-c" };

function lab(options: { naming?: "found" | "none" | "throws" | "never"; tableMs?: number } = {}) {
  const sent: { pid: number; signal: string; at: number }[] = [];
  const watch = new CaptureWatch({
    self: APP,
    ownBundle: BUNDLE,
    ownBrowsers: () => new Set([4400]),
    processes: () => new Promise((done) => setTimeout(() => done(TABLE), options.tableMs ?? 40)),
    taskOf: (pid) => {
      const naming = options.naming ?? "found";
      if (naming === "throws") return Promise.reject(new Error("ps failed"));
      if (naming === "never") return new Promise(() => {});
      return Promise.resolve(naming === "none" ? undefined : OWNERS[pid]);
    },
    signal: (pid, signal) => sent.push({ pid, signal, at: Date.now() }),
    run: "run",
  });
  const signalsTo = (pid: number) => sent.filter((s) => s.pid === pid).map((s) => s.signal);
  return { watch, sent, signalsTo };
}

const LONGEST_MS = ANSWER_WAIT_MS + NAMING_LIMIT_MS + 1_000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("stops every crewmate's program macOS did not refuse, and nothing else, in every case", async () => {
  let cases = 0;
  for (const program of PROGRAMS)
    for (const service of ["kTCCServiceMicrophone", "kTCCServiceSystemPolicyAppData"])
      for (const preflight of [false, true])
        for (const responsible of [APP, OTHER_APP])
          for (const answer of [2, 1, 0, undefined] as const)
            for (const answerMs of answer === undefined ? [0] : [0, 12, 200])
              for (const naming of ["found", "none", "throws", "never"] as const) {
                // A crewmate's shell is known to the app by what it started, so
                // the one case that needs its name to tell it from a helper has it.
                if (program.pid === 4205 && naming !== "found") continue;
                cases += 1;
                const { watch, signalsTo } = lab({ naming });
                const request: CaptureRequest = {
                  request: "210.7",
                  service,
                  preflight,
                  responsible,
                  accessing: program.pid,
                  program: program.path,
                };
                watch.heard(captureContext(request));
                watch.heard(captureAttribution(request));
                await vi.advanceTimersByTimeAsync(answerMs);
                if (answer !== undefined) watch.heard(captureResult("210.7", answer));
                await vi.advanceTimersByTimeAsync(LONGEST_MS);
                const signals = signalsTo(program.pid);
                const told = watch.reading();
                const label = JSON.stringify({
                  ...{ program: program.name, service, preflight, responsible },
                  ...{ answer, answerMs, naming },
                });
                const opened =
                  service === "kTCCServiceMicrophone" && !preflight && responsible === APP;
                if (!opened) {
                  expect(signals, label).toEqual([]);
                  expect(told, label).toEqual([]);
                } else if (program.side === "crew" && answer !== 0) {
                  expect(signals, label).toEqual(["SIGSTOP", "SIGKILL"]);
                  expect(told, label).toHaveLength(1);
                  expect(told[0]?.taskId, label).toBe(
                    naming === "found" ? OWNERS[program.pid] : undefined,
                  );
                } else {
                  expect(signals, label).not.toContain("SIGKILL");
                  // A paused program is always let go again.
                  expect(signals, label).toEqual(signals.length ? ["SIGSTOP", "SIGCONT"] : []);
                  if (program.name === "app's helper" && naming !== "never")
                    expect(signals, label).toEqual([]);
                  if (program.pid === APP) expect(signals, label).toEqual([]);
                  expect(told, label).toEqual([]);
                }
              }
  // 6 programs of 320 cases, and the one that needs its name of 80.
  expect(cases).toBe(6 * 320 + 80);
});

it("leaves the app's own helper alone in every order of its lines beside a recorder's", async () => {
  const lines = (pid: number, program: string, request: string) => {
    const asked = { request, responsible: APP, accessing: pid, program };
    return [captureContext(asked), captureAttribution(asked), captureResult(request, 2)];
  };
  const own = lines(4300, HELPER, "210.8");
  const crew = lines(4202, "/opt/example/bin/recorder", "210.9");
  const orders: string[][] = [];
  const merge = (a: string[], b: string[], made: string[]): void => {
    if (!a.length || !b.length) {
      orders.push([...made, ...a, ...b]);
      return;
    }
    merge(a.slice(1), b, [...made, a[0] ?? ""]);
    merge(a, b.slice(1), [...made, b[0] ?? ""]);
  };
  merge(own, crew, []);
  expect(orders).toHaveLength(20);
  for (const order of orders)
    for (const gapMs of [0, 5, 60]) {
      const { watch, signalsTo } = lab();
      for (const line of order) {
        watch.heard(line);
        await vi.advanceTimersByTimeAsync(gapMs);
      }
      await vi.advanceTimersByTimeAsync(LONGEST_MS);
      expect(signalsTo(4300)).toEqual([]);
      expect(signalsTo(4202)).toEqual(["SIGSTOP", "SIGKILL"]);
      expect(watch.reading().map(({ taskId, program }) => ({ taskId, program }))).toEqual([
        { taskId: "task-a", program: "recorder" },
      ]);
    }
});

it("pauses a program as its request is read, before its task is looked for", () => {
  const { watch, signalsTo } = lab({ naming: "never" });
  const asked = { request: "210.1", responsible: APP, accessing: 4202, program: "/opt/recorder" };
  watch.heard(captureContext(asked));
  watch.heard(captureAttribution(asked));
  expect(signalsTo(4202)).toEqual(["SIGSTOP"]);
  // The app quits while the program is paused: it ends rather than hang for good.
  watch.stop();
  expect(signalsTo(4202)).toEqual(["SIGSTOP", "SIGKILL"]);
});

it("names a program started again in a loop once, and stops it each time", async () => {
  const { watch, signalsTo } = lab();
  for (const request of ["210.1", "210.2", "210.3"]) {
    const asked = { request, responsible: APP, accessing: 4202, program: "/opt/recorder" };
    watch.heard(captureContext(asked));
    watch.heard(captureAttribution(asked));
    watch.heard(captureResult(request, 2));
    await vi.advanceTimersByTimeAsync(LONGEST_MS);
  }
  expect(signalsTo(4202).filter((signal) => signal === "SIGKILL")).toHaveLength(3);
  expect(watch.reading()).toHaveLength(1);
});
