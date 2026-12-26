import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computerLoadReadingSchema } from "@shared/load";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ENDED_CHECK_MS,
  HELD_AFTER_MS,
  PRIVACY_WAIT_KEEP_MS,
  QuestionWatch,
} from "./questionWatch";

/**
 * #922: a crewmate's program made macOS ask for a folder on a Mac nobody sat
 * at, and Infinitary told its person nothing. INF-18541's approved plan shows
 * every question on its task, and has it stand until macOS logs the answer.
 *
 * `folder-questions.ndjson` is a disposable virtual Mac's own log of
 * 2026-12-25, its app standing in for Infinitary: `ls` held at Documents (930)
 * and stopped, a second `ls` held behind that question with no folder line
 * (966), two held at Desktop (969 asked, 970 behind it), `find ~` held (972),
 * then macOS's answers long after every one of them had ended.
 * `whole-disk-search.ndjson` is a Mac's log of 2026-10-24, when `find /`
 * reached other apps' data and macOS answered from an earlier choice.
 */
const lines = (name: string) =>
  readFileSync(join(__dirname, "../../../tests/fixtures/privacy-log", name), "utf8")
    .split("\n")
    .filter(Boolean);
const FOLDERS = lines("folder-questions.ndjson");
const SEARCH = lines("whole-disk-search.ndjson");
const requests = (from: string[], ...ids: string[]) =>
  from.filter((line) => ids.some((id) => line.includes(`msgID=${id},`)));
const APP_DATA = requests(SEARCH, "4855.321");
const isResult = (line: string) => line.includes("AUTHREQ_RESULT");

const LAB = 919;
const SEARCHING_APP = 58701;
const CREWMATE = 35236;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function watching(options: { self?: number; tasks?: Record<number, string> } = {}) {
  const { self = LAB, tasks = {} } = options;
  const ended = new Set<number>();
  const watch = new QuestionWatch({
    self,
    ownBundle: undefined,
    taskOf: async (pid) => tasks[pid],
    startedAt: async (pid) => `birth of ${pid}`,
    running: (pid) => !ended.has(pid),
    end: (pid) => ended.add(pid),
  });
  return {
    watch,
    ended,
    hear: async (heard: string[]) => {
      for (const line of heard) watch.heard(line);
      await vi.advanceTimersByTimeAsync(0);
    },
    told: () =>
      watch.reading().map(({ taskId, question, program, state, standing }) => ({
        ...(taskId ? { taskId } : {}),
        question,
        program,
        state,
        ...(standing ? { standing } : {}),
      })),
  };
}

it("tells of a program held at Documents, and keeps its question standing after the program ended", async () => {
  const { watch, hear, told, ended } = watching({ tasks: { 930: "tidy-notes" } });
  await hear(requests(FOLDERS, "154.51", "154.52").filter((line) => !line.includes("authValue=2")));
  const asked = { taskId: "tidy-notes", question: "documents", program: "ls" };
  expect(told()).toEqual([{ ...asked, state: "waiting", standing: true }]);

  ended.add(930);
  await vi.advanceTimersByTimeAsync(2 * ENDED_CHECK_MS);
  expect(told()).toEqual([{ ...asked, state: "stopped", standing: true }]);
  // Nobody answers for an hour: the question is still on that Mac's screen.
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(told()).toEqual([{ ...asked, state: "stopped", standing: true }]);

  await hear(requests(FOLDERS, "154.52").filter(isResult));
  expect(told()).toEqual([]);
  watch.stop();
});

it("tells of a program held behind another's question, which macOS logs no folder line for", async () => {
  const { watch, hear, told } = watching({
    tasks: { 930: "tidy-notes", 966: "count-words" },
  });
  const [answer, ...before] = requests(FOLDERS, "154.51", "154.52", "154.53").reverse();
  await hear(before.reverse());
  expect(told()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(HELD_AFTER_MS);
  expect(told()).toEqual([
    {
      taskId: "tidy-notes",
      question: "documents",
      program: "ls",
      state: "waiting",
      standing: true,
    },
    { taskId: "count-words", question: "documents", program: "ls", state: "waiting" },
  ]);
  await hear([answer!]);
  expect(told().map(({ taskId, state }) => [taskId, state])).toEqual([
    ["count-words", "allowed"],
    ["tidy-notes", "allowed"],
  ]);
  watch.stop();
});

it("follows the whole evening: five programs held, two questions, both answered late", async () => {
  const pids = [930, 966, 969, 970, 972];
  const { watch, hear, told } = watching({
    tasks: Object.fromEntries(pids.map((pid) => [pid, `task-${pid}`])),
  });
  const answers = FOLDERS.findIndex((line) => line.includes("authValue=2"));
  await hear(FOLDERS.slice(0, answers));
  await vi.advanceTimersByTimeAsync(HELD_AFTER_MS);
  const byTask = () =>
    Object.fromEntries(told().map(({ taskId, question, state }) => [taskId, [question, state]]));
  // Two questions stand, so which of them holds the last three programs is not known.
  expect(byTask()).toEqual({
    "task-930": ["documents", "waiting"],
    "task-966": ["any", "waiting"],
    "task-969": ["desktop", "waiting"],
    "task-970": ["any", "waiting"],
    "task-972": ["any", "waiting"],
  });
  await hear(FOLDERS.slice(answers, answers + 1));
  expect(byTask()["task-930"]).toEqual(["documents", "allowed"]);
  expect(byTask()["task-972"]).toEqual(["any", "waiting"]);
  await hear(FOLDERS.slice(answers + 1));
  expect(byTask()).toEqual({
    "task-930": ["documents", "allowed"],
    "task-966": ["any", "other"],
    "task-969": ["desktop", "refused"],
    "task-970": ["any", "other"],
    "task-972": ["any", "other"],
  });
  watch.stop();
});

it("says nothing of a request macOS answered from an earlier choice, as it did on 2026-10-24", async () => {
  const { watch, hear, told } = watching({
    self: SEARCHING_APP,
    tasks: { [CREWMATE]: "search" },
  });
  await hear(SEARCH);
  await vi.advanceTimersByTimeAsync(HELD_AFTER_MS);
  expect(told()).toEqual([]);
  watch.stop();
});

it("tells of other apps' data once for one search's several requests, and ends with the last answer", async () => {
  const { watch, hear, told } = watching({
    self: SEARCHING_APP,
    tasks: { [CREWMATE]: "search" },
  });
  const second = APP_DATA.map((line) => line.replaceAll("4855.321", "4855.322"));
  await hear([...APP_DATA, ...second].filter((line) => !isResult(line)));
  const wait = { taskId: "search", question: "app-data", program: "2.1.309" };
  expect(told()).toEqual([{ ...wait, state: "waiting", standing: true }]);
  await hear(APP_DATA.filter(isResult));
  expect(told()).toEqual([{ ...wait, state: "waiting", standing: true }]);
  await hear(second.filter(isResult).map((line) => line.replace("authValue=2", "authValue=0")));
  expect(told()).toEqual([{ ...wait, state: "refused" }]);
  await vi.advanceTimersByTimeAsync(PRIVACY_WAIT_KEEP_MS + 1);
  expect(told()).toEqual([]);
  watch.stop();
});

it("passes over another app's request, and names no task for a program no task owns", async () => {
  const open = APP_DATA.filter((line) => !isResult(line));
  const other = watching({ self: 4242, tasks: { [CREWMATE]: "search" } });
  await other.hear(open);
  expect(other.told()).toEqual([]);

  const unowned = watching({ self: SEARCHING_APP });
  await unowned.hear(open);
  expect(unowned.told()).toEqual([
    { question: "app-data", program: "2.1.309", state: "waiting", standing: true },
  ]);
  other.watch.stop();
  unowned.watch.stop();
});

it("closes an open question when the log reader ends, and tells of none it had not told yet", async () => {
  const open = APP_DATA.filter((line) => !isResult(line));
  const heard = watching({ self: SEARCHING_APP, tasks: { [CREWMATE]: "search" } });
  await heard.hear(open);
  heard.watch.unheard();
  expect(heard.told()).toEqual([
    { taskId: "search", question: "app-data", program: "2.1.309", state: "unheard" },
  ]);
  await heard.hear(APP_DATA.filter(isResult));
  expect(heard.told()).toHaveLength(1);

  const looking = watching({ self: SEARCHING_APP, tasks: { [CREWMATE]: "search" } });
  for (const line of open) looking.watch.heard(line);
  looking.watch.unheard();
  await vi.advanceTimersByTimeAsync(HELD_AFTER_MS);
  expect(looking.told()).toEqual([]);
  heard.watch.stop();
  looking.watch.stop();
});

/** The lines of one request, the first Documents one with its permission named another way. */
const asking = (service: string, preflight = "no") =>
  requests(FOLDERS, "154.52")
    .filter((line) => !isResult(line))
    .map((line) =>
      line
        .replaceAll("kTCCServiceSystemPolicyDocumentsFolder", service)
        .replace("preflight=no", `preflight=${preflight}`),
    );

it("tells of an unlisted permission only once macOS shows its question, and never of a device", async () => {
  const tasks = { 930: "tidy-notes" };
  const contacts = watching({ tasks });
  const [prompting, ...quiet] = asking("kTCCServiceAddressBook").reverse();
  await contacts.hear(quiet.reverse());
  expect(contacts.told()).toEqual([]);
  await contacts.hear([prompting!]);
  expect(contacts.told()).toEqual([
    { taskId: "tidy-notes", question: "any", program: "ls", state: "waiting", standing: true },
  ]);
  contacts.watch.stop();
  for (const service of ["kTCCServiceMicrophone", "kTCCServiceCamera"]) {
    const device = watching({ tasks });
    await device.hear(asking(service));
    expect(device.told()).toEqual([]);
    device.watch.stop();
  }
});

// The approved plan: "no reading, line or card carries a file path".
it("carries a program's file name and nothing of its folder, in a reading the home accepts", async () => {
  const { watch, hear } = watching({ tasks: { 930: "tidy-notes" } });
  await hear(
    asking("kTCCServiceSystemPolicyDocumentsFolder").map((line) =>
      // The log's JSON escapes each slash.
      line.replaceAll("\\/bin\\/ls", "/Users/person/Private client/bin/count words"),
    ),
  );
  const reading = computerLoadReadingSchema.parse({
    status: "fresh",
    runs: [],
    privacyWaits: watch.reading(),
  });
  expect(reading.privacyWaits?.[0]?.program).toBe("count words");
  expect(JSON.stringify(reading)).not.toMatch(/Private client|\/bin/);
  watch.stop();
});
