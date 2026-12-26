import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import {
  computer,
  fenced,
  homeOf,
  put,
  type WorkComputer,
} from "../../../tests/helpers/outsideWordsHome";
import { LOCAL_MACHINE_ID } from "../session/session";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";

/**
 * INF-18567: "Google or X content past its days, or deleted by the person,
 * also goes from the Claude client's own files on every computer a task ran
 * on before it moved to another one, the first mate's computer included."
 *
 * The rule, over every walk of two or three stays across the home and two
 * computers that run work, whether or not the task has opened a conversation
 * in the last one yet: a passage in the client's files of a conversation
 * a task left on a computer is replaced there exactly when it is due, once
 * that computer is in reach, and never while that conversation is open there.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const READ_AT = Date.UTC(2026, 8, 20, 16, 5);
const LATER_AT = READ_AT + 10 * DAY;
const WORDS = "The invoice for the October shoot is attached.";
const LATER_WORDS = "Payment is due by November 4.";
const OWN = "I answered Lena.";
const NOTE = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);
const TASK = "t-lena";
const STAYED = "t-stayed";

const TEXT = `${fenced(WORDS, READ_AT)}\n${OWN}\n${fenced(LATER_WORDS, LATER_AT)}`;
const LINES = `${[fenced(WORDS, READ_AT), OWN, fenced(LATER_WORDS, LATER_AT)]
  .map((text) =>
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }),
  )
  .join("\n")}\n`;

const HOME = "home";
const PLACES = [HOME, "studio", "laptop"];
/** The session a task's stay opened, by the stay's place in its walk. */
const sessionOf = (stay: number) => `${stay}0cd136b-1ae0-4fc3-b4e1-3c8a17807411`;

const next = (walk: string[]) =>
  PLACES.filter((place) => place !== walk.at(-1)).map((place) => [...walk, place]);
const TWO_STAYS = PLACES.flatMap((place) => next([place]));
const WALKS = [...TWO_STAYS, ...TWO_STAYS.flatMap(next)];

/** The client's own files of a session: its transcript, one an account's own login left, and an output it saved. */
function clientFiles(terminal: string, session: string): string[] {
  const at = (folder: string) => join(folder, "projects/-made-up", session);
  return [
    put(`${at(terminal)}.jsonl`, LINES),
    put(`${at(join(dirname(terminal), ".claude-infinitary-ada"))}.jsonl`, LINES),
    put(join(at(terminal), "tool-results/toolu_01.txt"), TEXT),
  ];
}

/** Writes a session of a task as its turn on a computer records it. */
function recordSession(tasks: TaskService, task: string, session: string, place: string): void {
  tasks.turns.setSessionFile(task, session, {
    file: `${session}.jsonl`,
    computer: place,
    device_id: place === HOME ? LOCAL_MACHINE_ID : place,
    provider: CLAUDE_PROVIDER_ID,
    model: "claude-opus-5",
    account_id: null,
    began: "start",
  });
}

/** Moves the task as the app does, from one computer to the next. */
function moveTask(tasks: TaskService, from: string, to: string): void {
  const idOf = (place: string) => (place === HOME ? LOCAL_MACHINE_ID : place);
  tasks.placement.commitComputerMove(TASK, {
    deviceId: to === HOME ? null : to,
    repoDir: "",
    worktreeDir: "",
    branch: "",
    move: { from: idOf(from), to: idOf(to), by: "captain", at: READ_AT, phase: "retiring" },
    actor: "host",
    text: "Moved.",
  });
}

/** A task that ran its stays in `walk`, one conversation in each but a last one not `opened` yet, and one that never moved off the studio. */
function moved(walk: readonly string[], opened = true) {
  let recordedAt = READ_AT;
  const tasks = new TaskService({
    db: freshDatabase(),
    strict: true,
    now: () => ++recordedAt,
  });
  const computers = PLACES.filter((place) => place !== HOME).map(computer);
  const home = homeOf(tasks, LATER_AT + DAY, computers);
  const terminalAt = (place: string) =>
    computers.find(({ id }) => id === place)?.terminal ?? home.terminal;
  const [first = HOME] = walk;
  for (const [id, place] of [
    [TASK, first],
    [STAYED, "studio"],
  ] as const)
    seedTask(tasks, {
      id,
      title: "Answer Lena",
      status: "running",
      ...(place === HOME ? {} : { deviceId: place }),
    });
  const stays = walk.flatMap((place, stay) => {
    const before = walk[stay - 1];
    if (before) moveTask(tasks, before, place);
    const left = stay < walk.length - 1;
    if (!left && !opened) return [];
    recordSession(tasks, TASK, sessionOf(stay), place);
    // The home keeps a copy of every conversation, wherever it ran.
    put(join(home.homeData, "crewmates", TASK, "sessions", `${sessionOf(stay)}.jsonl`), LINES);
    const session = sessionOf(stay);
    return [{ place, session, left, files: clientFiles(terminalAt(place), session) }];
  });
  recordSession(tasks, STAYED, sessionOf(8), "studio");
  // Neither is a moved task's: a conversation still where it ran, which its own pass cleans, and another program's.
  const others = [
    ...clientFiles(terminalAt("studio"), sessionOf(8)),
    ...PLACES.flatMap((place) => clientFiles(terminalAt(place), sessionOf(9))),
  ];
  return { tasks, home, computers, stays, others };
}

type Moved = ReturnType<typeof moved>;
type Stay = Moved["stays"][number];

const PASSES = {
  "the older words are due": { now: READ_AT + 30 * DAY, older: false, later: true },
  "the person deletes them": { deletes: true, older: false, later: false },
  "nothing is due": { now: LATER_AT + 2 * DAY, older: true, later: true },
} as const;

const MEANWHILE = ["in reach", "out of reach", "still in it"] as const;

/** Whether each file holds the older words, the later ones, the note and the crewmate's own. */
const held = (files: readonly string[]) =>
  files.map((file) => {
    const text = readFileSync(file, "utf8");
    return [WORDS, LATER_WORDS, NOTE, OWN].map((words) => text.includes(words));
  });
const all = (files: readonly string[], texts: boolean[]) => files.map(() => texts);
const WHOLE = [true, true, false, true];

const LAST = ["opened", "not opened yet"] as const;
type Case = {
  walk: string[];
  last: (typeof LAST)[number];
  when: keyof typeof PASSES;
  there: (typeof MEANWHILE)[number];
};
const CASES = WALKS.flatMap((walk) =>
  LAST.flatMap((last) =>
    Object.keys(PASSES).flatMap((when) => MEANWHILE.map((there) => ({ walk, last, when, there }))),
  ),
) as Case[];

describe("words from outside in the Claude client's files of a conversation a task left as it moved", () => {
  it.each(CASES)(
    "after $walk, the last $last, with a computer it left $there, go exactly when due: $when",
    async ({ walk, last, when, there }) => {
      const pass = PASSES[when];
      const { home, computers, stays, others } = moved(walk, last === "opened");
      const left = stays.filter((stay) => stay.left);
      const leftOnWork = left.filter(({ place }) => place !== HOME);
      const due = [pass.older, pass.later, !pass.older, true];
      for (const at of computers) {
        if (there === "out of reach") at.inReach = false;
        const latest = leftOnWork.findLast(({ place }) => place === at.id);
        if (there === "still in it" && latest) at.open.set(TASK, latest.session);
      }

      if ("now" in pass) home.clock.now = pass.now;
      if ("deletes" in pass) {
        const answer = await home.saved.deleteNow();
        const away = [...new Set(leftOnWork.map(({ place }) => place))].sort();
        if (there === "out of reach")
          expect({ ...answer, elsewhere: answer.elsewhere?.map(({ computer }) => computer).sort() })
            // It counts as deleted from only once it is, everywhere.
            .toEqual({
              conversations: away.length > 0 ? 0 : 1,
              waiting: 0,
              elsewhere: away.length > 0 ? away : undefined,
            });
        else if (there === "in reach") expect(answer).toEqual({ conversations: 1, waiting: 0 });
      } else await home.tick();

      const waits = ({ place, session }: Stay) =>
        place !== HOME &&
        (there === "out of reach" ||
          computers.some(({ id, open }) => id === place && open.get(TASK) === session));
      for (const stay of left)
        expect(held(stay.files)).toEqual(all(stay.files, waits(stay) ? WHOLE : due));

      for (const at of computers) {
        at.inReach = true;
        at.open.clear();
      }
      home.clock.now += there === "out of reach" ? 60_000 : HOUR;
      await home.tick();
      for (const { files } of left) expect(held(files)).toEqual(all(files, due));

      // The conversation it is in now has its own pass, which a delete runs at the home too.
      const current = stays.find((stay) => !stay.left)?.files ?? [];
      const own = walk.at(-1) === HOME && "deletes" in pass;
      expect(held(current)).toEqual(all(current, own ? due : WHOLE));
      expect(held(others)).toEqual(all(others, WHOLE));
    },
  );

  it("stay in one its task can open again where it runs now, and go once the task has moved on", async () => {
    const { tasks, home, stays, computers } = moved(["studio", HOME]);
    // The builder rested and a repair works in its place (`repairLane.ts`).
    const [atStudio, builder] = stays as [Stay, Stay];
    recordSession(tasks, TASK, sessionOf(5), HOME);
    tasks.turns.setConversations(TASK, {
      builder: { token: builder.session },
      lastWorked: "repair",
    });
    home.clock.now = READ_AT + 30 * DAY;
    await home.tick();
    expect(held(builder.files)).toEqual(all(builder.files, WHOLE));
    expect(held(atStudio.files)).toEqual(all(atStudio.files, [false, true, true, true]));

    moveTask(tasks, HOME, "studio");
    home.clock.now += HOUR;
    await home.tick();
    expect(computers.map(({ asked }) => asked)).toEqual([2, 2]);
    expect(held(builder.files)).toEqual(all(builder.files, [false, true, true, true]));
  });

  it("go from one its task ran in again there and left again before the next pass", async () => {
    const { tasks, home, stays } = moved(["studio", HOME]);
    const [atStudio] = stays as [Stay, Stay];
    await home.saved.deleteNow();
    expect(held(atStudio.files)).toEqual(all(atStudio.files, [false, false, true, true]));

    moveTask(tasks, HOME, "studio");
    recordSession(tasks, TASK, atStudio.session, "studio");
    for (const file of atStudio.files) put(file, file.endsWith(".txt") ? TEXT : LINES);
    moveTask(tasks, "studio", HOME);
    recordSession(tasks, TASK, sessionOf(5), HOME);

    home.clock.now += HOUR;
    await home.saved.deleteNow();
    expect(held(atStudio.files)).toEqual(all(atStudio.files, [false, false, true, true]));
  });

  it("stay in one opened there again since the pass looked, and go once it closed", async () => {
    const { home, computers, stays } = moved(["studio", HOME]);
    const [studio] = computers as [WorkComputer, WorkComputer];
    const [left] = stays as [Stay, Stay];
    studio.whileRead = () => studio.open.set(TASK, left.session);
    await home.saved.deleteNow();
    expect(held(left.files)).toEqual(all(left.files, WHOLE));

    studio.whileRead = () => {};
    studio.open.clear();
    home.clock.now += HOUR;
    await home.tick();
    expect(held(left.files)).toEqual(all(left.files, [false, false, true, true]));
  });

  it("go once Infinitary is updated on a computer that does not take their names yet, and a delete says so", async () => {
    const { home, computers, stays } = moved(["studio", HOME]);
    const [studio] = computers as [WorkComputer, WorkComputer];
    const [left] = stays as [Stay, Stay];
    studio.changes = ["set-aside-words"];
    expect(await home.saved.deleteNow()).toEqual({
      conversations: 0,
      waiting: 0,
      elsewhere: [{ computer: "studio", conversations: 1, until: "update" }],
    });
    expect(held(left.files)).toEqual(all(left.files, WHOLE));

    studio.changes = ["set-aside-words", "left-claude-words"];
    home.clock.now += HOUR;
    await home.tick();
    expect(held(left.files)).toEqual(all(left.files, [false, false, true, true]));
  });
});
