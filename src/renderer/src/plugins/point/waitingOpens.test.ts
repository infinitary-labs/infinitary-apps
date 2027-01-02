import type { Card } from "@shared/cards";
import { nowGroupOf } from "@shared/nowPanel";
import { panelRestSchema } from "@shared/plugins/panelActionIds";
import { minimizedRowId } from "@shared/rowIds";
import type { TaskBoard, TaskDetail } from "@shared/tasks";
import { presentBoard } from "@shared/taskWaiting";
import { afterEach, expect, it, vi } from "vitest";
import { CONVERSATION_ENTRY_ID, shownEntry } from "../../app/stack";
import { useShellStore } from "../../app/store";
import { openTaskFromKey } from "./openTask";

/** INF-25065, the captain: "anything waiting on me, when clicked, should bring up what's waiting on me". */
const screen = vi.hoisted(() => ({ board: undefined as TaskBoard | undefined }));
vi.mock("../reads/appExecutor", () => ({
  boardOnScreen: () => screen.board,
  searchedTask: () => undefined,
  searchedTaskByKey: () => undefined,
  feedOnScreen: () => [],
}));
vi.mock("../frames/frameFocus", () => ({ hearFrameOut: () => {} }));
const { panelPoint } = await import("../panelPoint");

const aside = (id: string, extra: Partial<Card> = {}): Card => ({
  id,
  author: "crewmate",
  priority: 20,
  title: "RFC draft: worker environments",
  meta: "",
  body: "<p>Five optional votes.</p>",
  actions: [],
  status: "ready",
  createdAt: 1,
  minimized: true,
  ...extra,
});
function show(card: Card, tasks: Partial<TaskDetail>[]) {
  let held = card;
  vi.stubGlobal("window", {
    infinitary: {
      cards: {
        minimize: async () => {
          const { minimized: _aside, ...back } = held;
          held = back;
        },
        list: async () => [held],
      },
    },
  });
  useShellStore.setState({ cards: [card], records: [], cardIndex: 0, cardFocusTarget: null });
  const board = { seq: 1, at: 1, tasks, projects: [], links: [] } as unknown as TaskBoard;
  screen.board = presentBoard(board, [card]);
  expect(screen.board.tasks.map(nowGroupOf)).toEqual(["waiting"]);
}
const row = () =>
  panelPoint("now", { reads: ["tasks.board"], gate: async () => true, frame: () => null });
const broughtUp = () => ({
  card: useShellStore.getState().cardFocusTarget,
  records: useShellStore.getState().records.length,
});
const rfcTask = { id: "rfc", key: "INF-1", kind: "work", waitingCardId: null } as const;

afterEach(() => {
  vi.unstubAllGlobals();
  screen.board = undefined;
  useShellStore.setState({
    cards: [],
    records: [],
    conversation: null,
    cardIndex: 0,
    cardFocusTarget: null,
  });
});

it("the row of a done task brings up its put-aside note", async () => {
  show(aside("note", { taskId: "rfc" }), [{ ...rfcTask, status: "done" }]);
  await row().openTask("rfc");
  expect(broughtUp()).toEqual({ card: "note", records: 0 });
});

it("the key of a done task, pressed in a card's words, brings up its put-aside note", async () => {
  show(aside("note", { taskId: "rfc" }), [{ ...rfcTask, status: "done" }]);
  await openTaskFromKey({ id: "rfc" });
  expect(broughtUp()).toEqual({ card: "note", records: 0 });
});

it("a key pressed in the conversation brings its card up in front of it, and Esc comes back", async () => {
  show(aside("note", { taskId: "rfc" }), [{ ...rfcTask, status: "done" }]);
  const shown = () => shownEntry(useShellStore.getState())?.id;
  useShellStore.getState().openConversation();
  await openTaskFromKey({ id: "rfc" });
  expect(shown()).toBe("note");
  useShellStore.getState().returnToConversation();
  expect(shown()).toBe(CONVERSATION_ENTRY_ID);
});

it("the row of a put-aside card with no task brings it up, however long the card's id", async () => {
  const id = `card-fm-${"a1b2c3d4".repeat(7)}`;
  show(aside(id, { author: "firstmate" }), []);
  await row().openTask(minimizedRowId(id));
  await vi.waitFor(() => expect(broughtUp()).toEqual({ card: id, records: 0 }));
});

it("the row of a card its author ended while you had it aside brings that card up", async () => {
  const ended = { by: "crewmate", at: 1, line: "Its crewmate ended it" } as Card["ended"];
  show(aside("ask", { taskId: "rfc", ended }), [
    { ...rfcTask, status: "active", activity: "idle" },
  ]);
  await row().openTask("rfc");
  expect(broughtUp()).toEqual({ card: "ask", records: 0 });
});

it("a panel's key of a done task brings up its put-aside note, and its Open record the record", async () => {
  show(aside("note", { taskId: "rfc" }), [{ ...rfcTask, status: "done" }]);
  await row().openRecord("rfc");
  expect(broughtUp()).toEqual({ card: null, records: 1 });
  useShellStore.setState({ records: [] });
  await row().openRecord("rfc", { key: true });
  expect(broughtUp()).toEqual({ card: "note", records: 0 });
});

it("a rest on a long id's row is taken as its press is, and an id no row has is not", () => {
  const rested = (taskId: string) =>
    panelRestSchema.safeParse({ taskId, by: "pointer", byHand: true }).success;
  expect(rested(minimizedRowId("c".repeat(128)))).toBe(true);
  expect(rested(minimizedRowId("c".repeat(129)))).toBe(false);
  expect(rested("t".repeat(65))).toBe(false);
});
