import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computerLoadReadingSchema } from "@shared/load";
import type { ComputerResourcesView } from "@shared/resources";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrivacyWaitNotices } from "../placed/privacyWaitNotices";
import { ENDED_CHECK_MS, HELD_AFTER_MS, QuestionWatch, STILL_HELD_CHECK_MS } from "./questionWatch";

/**
 * The rule (INF-18541's approved plan): every waiting line gets exactly one
 * closing line - answered, stopped or no longer known - whatever order the
 * lines, a reader's end and a lost connection come in. And no reading or line
 * carries a file path.
 *
 * A bounded check: every order of up to four of the events below, repeats
 * included, on the real watch of a Mac that runs work and the real writer on
 * its home. After each event a task has its waiting lines and closing lines
 * in turn; once the Mac is back and its programs have ended, none is open.
 */
const FOLDERS = readFileSync(
  join(__dirname, "../../../tests/fixtures/privacy-log/folder-questions.ndjson"),
  "utf8",
)
  .split("\n")
  .filter(Boolean)
  // The log's JSON escapes each slash.
  .map((line) => line.replaceAll("\\/bin\\/ls", "/Users/person/Secret folder/ls"));
if (!FOLDERS.some((line) => line.includes("Secret folder"))) throw new Error("No path to look for");
const request = (id: string, answer: boolean) =>
  FOLDERS.filter(
    (line) =>
      line.includes(`msgID=${id},`) &&
      line.includes("AUTHREQ_RESULT") === answer &&
      // macOS repeats a waiting question's own lines when its turn comes.
      !line.includes("query=2"),
  );
const TASK = "tidy-notes";
const EVENTS = [
  "documents asked",
  "documents answered",
  "desktop asked",
  "desktop answered",
  "held behind",
  "program goes on",
  "programs end",
  "reader ends",
  "connection lost",
  "connection back",
  "helper restarts",
  "home restarts",
] as const;
type Event = (typeof EVENTS)[number];
const LONGEST = 4;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function world() {
  const kept = new Set<string>();
  const said: { state: string; text: string }[] = [];
  const readings: string[] = [];
  let ended = new Set<number>();
  let held = true;
  let inReach = true;
  const newWatch = () =>
    new QuestionWatch({
      self: 919,
      ownBundle: undefined,
      taskOf: async () => TASK,
      startedAt: async (pid) => `birth of ${pid}`,
      running: (pid) => !ended.has(pid),
      held: async () => held,
    });
  const newNotices = () =>
    new PrivacyWaitNotices({
      open: () => true,
      heard: (prefix) => [...kept].filter((name) => name.startsWith(prefix)),
      recordOnce: (once) => !kept.has(once) && !!kept.add(once),
      together: (write) => write(),
      progress: (_task, line, { state }) => said.push({ state, text: JSON.stringify(line) }),
      activity: () => {
        throw new Error("The task is open, so its lines are its own");
      },
    });
  let watch = newWatch();
  let notices = newNotices();
  let last: unknown[] = [];
  const observe = () => {
    if (inReach) last = watch.reading();
    readings.push(JSON.stringify(last));
    const view = {
      computers: [
        {
          computerId: "studio-mac",
          label: "Studio Mac",
          load: computerLoadReadingSchema.parse({
            status: inReach ? "fresh" : "unknown",
            runs: [],
            privacyWaits: last,
          }),
        },
      ],
    };
    notices.observe(view as unknown as ComputerResourcesView);
  };
  const act = async (event: Event) => {
    const hear = (lines: string[]) => {
      for (const line of lines) watch.heard(line);
    };
    if (event === "documents asked")
      hear([...request("154.51", false), ...request("154.52", false)]);
    if (event === "documents answered") hear(request("154.52", true));
    if (event === "desktop asked") hear([...request("154.54", false), ...request("154.56", false)]);
    if (event === "desktop answered") hear(request("154.56", true));
    if (event === "held behind") hear(requestsOf("154.53"));
    if (event === "program goes on") {
      held = false;
      await vi.advanceTimersByTimeAsync(STILL_HELD_CHECK_MS + ENDED_CHECK_MS);
      held = true;
    }
    if (event === "programs end") {
      ended = new Set([930, 966, 969]);
      await vi.advanceTimersByTimeAsync(2 * ENDED_CHECK_MS);
      ended = new Set();
    }
    if (event === "reader ends") watch.unheard();
    if (event === "connection lost") inReach = false;
    if (event === "connection back") inReach = true;
    if (event === "helper restarts") {
      watch.stop();
      watch = newWatch();
    }
    if (event === "home restarts") {
      notices = newNotices();
      // Nothing is read yet from a Mac out of reach since the home started.
      last = [];
    }
    await vi.advanceTimersByTimeAsync(HELD_AFTER_MS);
    const before = said.length;
    observe();
    if (!inReach && said.slice(before).some(({ state }) => state !== "waiting"))
      throw new Error(`${event}: a line closes for a Mac nobody can hear`);
  };
  return { said, readings, act, stop: () => watch.stop() };
}

function requestsOf(id: string): string[] {
  return FOLDERS.filter((line) => line.includes(`msgID=${id},`));
}

function* orders(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const before of orders(length - 1)) for (const event of EVENTS) yield [...before, event];
}

it("closes every waiting line exactly once, in every order", { timeout: 120_000 }, async () => {
  const closings = new Set<string>();
  let waited = 0;
  for (const order of orders(LONGEST)) {
    const { said, readings, act, stop } = world();
    const inTurn = (at: string) =>
      said.forEach(({ state }, index) => {
        if ((state === "waiting") !== (index % 2 === 0))
          throw new Error(`${at}: ${said.map((line) => line.state).join(", ")}`);
      });
    for (const event of order) {
      await act(event);
      inTurn(`${order.join(", ")} at ${event}`);
    }
    await act("connection back");
    await act("programs end");
    inTurn(`${order.join(", ")}, then the end`);
    if (said.length % 2 !== 0) throw new Error(`${order.join(", ")}: a waiting line stays open`);
    for (const { state } of said) if (state !== "waiting") closings.add(state);
    waited += said.length / 2;
    const written = JSON.stringify(said) + readings.join();
    if (written.includes("Secret folder")) throw new Error(`${order.join(", ")}: a path is told`);
    stop();
  }
  // Every kind of end was reached, so none of the orders above passed by telling nothing.
  expect(waited).toBeGreaterThan(1_000);
  expect([...closings].sort()).toEqual([
    "allowed",
    "other",
    "refused",
    "stopped",
    "unheard",
  ]);
});
