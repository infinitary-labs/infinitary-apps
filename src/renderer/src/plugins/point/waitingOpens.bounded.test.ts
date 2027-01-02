import type { Card } from "@shared/cards";
import type { TaskBoard, TaskView } from "@shared/tasks";
import { afterAll, expect, it, vi } from "vitest";
import { shownEntry, stackOf } from "../../app/stack";
import { useShellStore } from "../../app/store";
import { openTask, openTaskFromKey } from "./openTask";

/**
 * What a press on a task's key shows, in every state of a task with up to two
 * cards, on the real press and the real stack.
 *
 * Intent: "anything waiting on me, when clicked, should bring up what's
 * waiting on me".
 *
 * What waits is, in this order: the first decision on the stack the captain
 * can still answer, the card of a required step put off, then the newest other card,
 * one its author ended only if the captain had put it aside.
 *
 * The rules:
 * - a row shows what waits, whether or not it was put aside; only a task
 *   with no card and no such step opens its record;
 * - while a task waits on the captain, its key shows the same card, unless
 *   that is the card the key was pressed on, which opens the record;
 * - the key of a task that does not wait opens its record, and leaves a card
 *   put aside while its crewmate works where it is.
 */

const screen = vi.hoisted(() => ({ board: undefined as TaskBoard | undefined }));
vi.mock("../reads/appExecutor", () => ({
  boardOnScreen: () => screen.board,
  searchedTask: () => undefined,
}));

type Shape = {
  asks: boolean;
  aside: boolean;
  state: "up to date" | "ended" | "answered";
} | null;
const SHAPES: Shape[] = [
  null,
  ...[true, false].flatMap((asks) =>
    [true, false].flatMap((aside) =>
      (["up to date", "ended", "answered"] as const)
        // The app takes an ended card's choices away before any window draws it.
        .filter((state) => !(asks && state === "ended"))
        .map((state) => ({ asks, aside, state })),
    ),
  ),
];
const TASKS = [
  { status: "active", activity: "idle" },
  { status: "active", activity: "running" },
  { status: "open", activity: null },
  { status: "done", activity: null },
] as const;
const STEPS = [undefined, "deferred", "blocked"] as const;

const card = (id: string, createdAt: number, shape: Shape): Card =>
  ({
    id,
    ...(id === "elsewhere" ? {} : { taskId: "t" }),
    author: "crewmate",
    priority: 20,
    title: id,
    meta: "",
    body: "",
    actions: shape?.asks ? [{ id: "ok", label: "Go", default: true }] : [],
    status: "ready",
    createdAt,
    ...(shape?.aside ? { minimized: true } : {}),
    ...(shape?.state === "ended" ? { ended: { by: "crewmate", at: 9, line: "Ended" } } : {}),
    ...(shape?.state === "answered" ? { awaiting: "answer", sentBackAt: 5 } : {}),
  }) as Card;

const STEP_CARD = card("step", 3, { asks: true, aside: false, state: "up to date" });

/** The window with these cards, `front` shown, and what one press leaves on it. */
async function after(cards: Card[], task: TaskView, front: string, press: () => Promise<void>) {
  let held = cards;
  const asked: string[] = [];
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        minimize: async (id: string) => {
          held = held.map((one) => {
            if (one.id !== id) return one;
            const { minimized: _aside, ...back } = one;
            return back;
          });
        },
        list: async () => held,
      },
      task: {
        run: async (_id: string, op: string) => {
          asked.push(op);
          // The home puts the step's card up and the window hears of it before the answer.
          useShellStore.setState((s) => ({ cards: [...s.cards, STEP_CARD] }));
          return { ok: true, text: "" };
        },
      },
      tasks: { detail: async () => ({ ...task, waitingCardId: STEP_CARD.id }) },
    },
  });
  screen.board = { seq: 1, at: 1, tasks: [task], projects: [], links: [] };
  useShellStore.setState({ cards, records: [], cardIndex: 0, cardFocusTarget: null });
  useShellStore.setState({
    cardIndex: stackOf(useShellStore.getState()).findIndex((one) => one.id === front),
  });
  expect(shownEntry(useShellStore.getState())?.id).toBe(front);
  await press();
  const shell = useShellStore.getState();
  return {
    record: shell.records.length > 0,
    card: shell.records.length ? null : shell.cardFocusTarget,
    asked,
  };
}

afterAll(() => {
  vi.unstubAllGlobals();
  useShellStore.setState({ cards: [], records: [], cardIndex: 0, cardFocusTarget: null });
});

it("a key shows what waits on the captain as its row does, in every state of a task's cards", async () => {
  const pressed = { closest: () => ({}) } as unknown as Element;
  let cases = 0;
  for (const kind of TASKS)
    for (const step of STEPS)
      for (const first of SHAPES)
        for (const second of SHAPES) {
          const own = [
            ...(first ? [{ shape: first, card: card("first", 1, first) }] : []),
            ...(second ? [{ shape: second, card: card("second", 2, second) }] : []),
          ];
          const live = kind.status !== "done";
          const decision = own.find(({ shape }) => shape.asks && shape.state === "up to date");
          const answering = own.some(({ shape }) => shape.state === "answered");
          const working = kind.status === "active" && (kind.activity === "running" || answering);
          const putAside = own.some(({ shape }) => shape.aside);
          const waits =
            (putAside && !working) || (live && (decision !== undefined || step === "deferred"));
          const task = {
            id: "t",
            ...kind,
            waitingCardId: live ? (decision?.card.id ?? null) : null,
            ...(step ? { requiredAction: { state: step, cardId: "step" } } : {}),
          } as unknown as TaskView;
          const cards = [card("elsewhere", 0, null), ...own.map((one) => one.card)];
          // Said from the rule above, never from what the code answered.
          const answerable = live ? decision?.card.id : undefined;
          const asks = !answerable && kind.status === "open" && step === "deferred";
          const newest = own.filter(({ shape }) => shape.aside || shape.state !== "ended").at(-1);
          const expected = answerable ?? (asks ? STEP_CARD.id : newest?.card.id);
          const shows = {
            record: expected === undefined,
            card: expected ?? null,
            asked: asks ? ["show-card"] : [],
          };
          for (const on of cards.filter((one) => !one.minimized)) {
            cases += 1;
            const where = JSON.stringify({ kind, step, first, second, on: on.id });
            const row = await after(cards, task, on.id, () => openTask({ taskId: "t" }));
            const key = await after(cards, task, on.id, () =>
              openTaskFromKey({ id: "t" }, pressed),
            );
            expect(row, `row: ${where}`).toEqual(shows);
            expect(key, `key: ${where}`).toEqual(
              waits && expected !== on.id ? shows : { record: true, card: null, asked: [] },
            );
          }
        }
  expect(cases).toBe(2772);
});
