import type { CardPlaces } from "@shared/cardPlace";
import type { Card } from "@shared/cards";
import type { TaskBoardDelta, TaskView } from "@shared/tasks";
import { expect, it, vi } from "vitest";
import { appReadExecutor, boardAsRead } from "../plugins/reads/appExecutor";
import { type CardSearchState, cardSearchRows, listedRows } from "./cardSearchRows";

function decision(id: string, title: string, createdAt: number, fields: Partial<Card> = {}): Card {
  return {
    id,
    title,
    createdAt,
    author: "crewmate",
    meta: "Release checklist",
    status: "ready",
    priority: 50,
    body: "<p>Which verification run should the release use?</p>",
    actions: [{ id: "latest", label: "Use the latest run", default: true }],
    ...fields,
  };
}

const shell: CardSearchState = {
  cards: [
    decision("old-aside", "Review the previous release", 1, { minimized: true }),
    decision("shown", "Review offline sync before release", 2, { taskId: "offline-sync" }),
    decision("new", "Review the installer smoke results", 3),
    decision("held", "Review the pricing page", 4),
    decision("new-aside", "Review the rollback steps", 5, { minimized: true }),
  ],
  cardIndex: 0,
  heldBackCardIds: ["held"],
  unreadCardIds: ["shown", "new", "held"],
  records: [],
  thisMac: null,
};

// INF-7877 part 3: card words come from the title, project, task key, or author.
// SCR-2872 (the captain's ask to bring up a card "even when I don't write the title
// exactly"): any typed word lists a card, the task's title is searched too, and cards
// holding more of the words come first.
it("lists cards holding any typed word, those holding more first, across title, task, project, key and author", () => {
  const facts = (card: Card) =>
    card.taskId === "offline-sync"
      ? { project: "Desktop client", key: "APP-37", taskTitle: "Queue edits while offline" }
      : {};
  expect(cardSearchRows(shell, "app-37 OFFLINE client crewmate", facts)[0]).toEqual({
    cardId: "shown",
    label: "Review offline sync before release",
    context: "Desktop client · APP-37 · Shown",
    refusal: null,
    brings: "shown",
    release: false,
  });
  expect(cardSearchRows(shell, "queued edits", facts).map((row) => row.cardId)).toEqual(["shown"]);
  expect(cardSearchRows(shell, "installer rollback", facts).map((row) => row.cardId)).toEqual([
    "new",
    "new-aside",
  ]);
  expect(cardSearchRows(shell, "checklist", facts)).toEqual([]);
});

// INF-7877 part 3: pager order, newest put aside, then held by project focus.
it("lists stack cards before put-aside and held cards, with one state each", () => {
  expect(
    cardSearchRows(shell, "", () => ({})).map(({ cardId, context }) => [cardId, context]),
  ).toEqual([
    ["shown", "Shown"],
    ["new", "New"],
    ["new-aside", "Put aside"],
    ["old-aside", "Put aside"],
    ["held", "Other project"],
  ]);
});

// INF-7877 part 3: a view with changes off may read a put-aside row, not restore it.
it("explains why a put-aside card cannot return in a read-only view", () => {
  const remote: CardSearchState = {
    ...shell,
    thisMac: {
      role: "view",
      name: "Studio",
      address: "192.0.2.10",
      joinedAt: 0,
      contact: "in-reach",
      readOnly: "older-there",
      heardAt: null,
      caughtUp: 0,
    },
  };
  expect(cardSearchRows(remote, "rollback", () => ({}))[0]?.refusal).toBe(
    "Update Infinitary on Studio to make changes",
  );
  expect(cardSearchRows(remote, "pricing", () => ({}))[0]?.refusal).toBeNull();
});

// INF-7877 part 3: search lists open cards, not the ended entries the stack still shows.
it("omits a visible card that its author ended", () => {
  const ended = decision("ended", "Review the retired installer", 1, {
    ended: {
      by: "crewmate",
      at: 2,
      line: "Its crewmate ended this card. Nothing on it waits on you.",
    },
  });
  expect(cardSearchRows({ ...shell, cards: [ended] }, "installer", () => ({}))).toEqual([]);
  // INF-19801's approved plan: one put aside with something unsent stays put aside, so it is found there.
  const aside = { ...ended, minimized: true as const };
  expect(
    cardSearchRows({ ...shell, cards: [aside] }, "installer", () => ({})).map((row) => [
      row.cardId,
      row.context,
    ]),
  ).toEqual([["ended", "Put aside"]]);
});

// Plan point 8 and the captain's choice on the glance's keyboard route ("Add the same shortlist to an existing
// keyboard view"): the open cards the glance lists, then its working tasks, narrowed by what is typed.
it("lists what the glance lists: open cards, not put-aside ones, then the working tasks, newest first", () => {
  const task = (id: string, key: string, title: string, updatedAt: number, activity: string) =>
    ({ id, key, title, updatedAt, activity, status: "active" }) as TaskView;
  const tasks = [
    task("t-1", "APP-1", "Write the importer", 1, "running"),
    task("t-2", "APP-2", "Waiting on nothing", 3, "idle"),
    task("t-3", "APP-3", "Fix the installer", 2, "running"),
  ];
  expect(listedRows(shell, tasks, "").map((row) => row.label)).toEqual([
    "Review offline sync before release",
    "Review the installer smoke results",
    "Review the pricing page",
    "Fix the installer",
    "Write the importer",
  ]);
  expect(listedRows(shell, tasks, "app-3").map((row) => row.label)).toEqual(["Fix the installer"]);
});

// The captain's same-shortlist choice: a board that arrives before its card still ranks as the glance ranks it,
// and each later change reaches the list from the board already held, with no other board read.
it("ranks the board as the core holds it, through its pushed changes, reading it once", async () => {
  const waiting = {
    id: "t-1",
    key: "APP-1",
    title: "Pick the sync order",
    updatedAt: 2,
    status: "active",
    activity: "running",
    waitingCardId: "card-not-here-yet",
  } as TaskView;
  const working = {
    id: "t-2",
    key: "APP-2",
    title: "Write the importer",
    updatedAt: 1,
    status: "active",
    activity: "running",
  } as TaskView;
  const deltas = new Set<(delta: TaskBoardDelta) => void>();
  const read = vi.fn(async () => ({
    seq: 1,
    at: 1,
    projects: [],
    tasks: [waiting, working],
    links: [],
  }));
  vi.stubGlobal("window", {
    infinitary: {
      plugins: { read },
      events: { on: () => () => {} },
      tasks: {
        onBoardJson: () => () => {},
        onBoardDelta: (listener: (delta: TaskBoardDelta) => void) => {
          deltas.add(listener);
          return () => deltas.delete(listener);
        },
      },
    },
  });
  const listed = () =>
    listedRows({ ...shell, cards: [] }, boardAsRead()?.tasks ?? [], "").map((row) => row.label);
  const stop = appReadExecutor().subscribe(
    "tasks.board",
    { closed: false },
    { onValue: () => {}, onError: () => {} },
  );
  try {
    await vi.waitFor(() => expect(listed()).toEqual(["Write the importer"]));
    for (const push of deltas)
      push({
        baseSeq: 1,
        seq: 2,
        at: 2,
        upserts: [{ ...working, title: "Write the exporter", updatedAt: 3 }],
        removed: [],
        projects: [],
        links: { added: [], removed: [] },
      } as unknown as TaskBoardDelta);
    await vi.waitFor(() => expect(listed()).toEqual(["Write the exporter"]));
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});

// SCR-2872: a row inside an automation card is found by its own words and brings
// that card, as the voice's go-to does (docs/live-voice.md, "Moving through the cards").
it("lists a row inside an automation card after it, bringing the automation card", () => {
  const row = decision("export-send", "Send this week's reach export?", 6, { taskId: "export" });
  const placed: CardPlaces = {
    places: [
      { id: "new", place: { place: "on_stack" } },
      {
        id: "export-send",
        place: { place: "inside", holder: "new", holderPlace: { place: "on_stack" } },
      },
    ],
    rows: [row],
  };
  const rows = cardSearchRows(shell, "", () => ({}), placed);
  expect(rows.map(({ cardId, brings }) => [cardId, brings]).slice(1, 3)).toEqual([
    ["new", "new"],
    ["export-send", "new"],
  ]);
  expect(cardSearchRows(shell, "reach export", () => ({}), placed)).toEqual([
    {
      cardId: "export-send",
      label: "Send this week's reach export?",
      context: "New",
      refusal: null,
      brings: "new",
      release: false,
    },
  ]);
});

// SCR-2872: a card waiting off the stack is listed last, saying where it waits; only a
// crewmate's card held for its close-out comes forward, through the bring forward request.
it("lists cards waiting off the stack with where each waits", () => {
  const waiting = (id: string, createdAt: number, author: Card["author"] = "crewmate") =>
    decision(id, `Review the ${id} wait`, createdAt, { awaiting: "answer", author });
  const cards = [
    waiting("merge", 10),
    waiting("answer", 11),
    waiting("crew-close", 12),
    waiting("mate-close", 13, "firstmate"),
  ];
  const placed: CardPlaces = {
    places: [
      { id: "merge", place: { place: "waiting", wait: { for: "merge" } } },
      { id: "answer", place: { place: "waiting", wait: { for: "answer" } } },
      {
        id: "crew-close",
        place: {
          place: "waiting",
          wait: { for: "close-out", writer: { kind: "crewmate", taskId: "t" } },
        },
      },
      {
        id: "mate-close",
        place: { place: "waiting", wait: { for: "close-out", writer: { kind: "firstmate" } } },
      },
    ],
    rows: [],
  };
  const rows = cardSearchRows({ ...shell, cards }, "wait", () => ({}), placed);
  expect(
    rows.map(({ cardId, context, refusal, release }) => [cardId, context, refusal, release]),
  ).toEqual([
    ["mate-close", "Waiting", "Comes back when the first mate's turn ends", false],
    ["crew-close", "Waiting", null, true],
    ["answer", "Waiting", "Comes back when its author answers", false],
    ["merge", "Waiting", "Comes back when its change merges", false],
  ]);
  expect(cardSearchRows({ ...shell, cards }, "wait", () => ({}))).toEqual([]);
});

// INF-16580, the captain's "dismiss the plan card and let it come back when critique is done";
// its plan: opening the card early from command search shows it with its running line.
it("lists a plan card away for its critique after the stack's cards, and no other card held off it", () => {
  const away = decision("plan", "Plan: post the tide board each morning", 6, {
    taskId: "tide-board",
    awaiting: "close-out",
  });
  const writing = decision("writing", "Plan: post the harbor report", 7, {
    taskId: "harbor",
    awaiting: "close-out",
  });
  const facts = (card: Card) =>
    card.taskId === "tide-board" ? { project: "Harbor", key: "HAR-4", away: true } : {};
  const rows = cardSearchRows({ ...shell, cards: [...shell.cards, away, writing] }, "", facts);
  expect(rows.map(({ cardId, context }) => [cardId, context])).toEqual([
    ["shown", "Shown"],
    ["new", "New"],
    ["new-aside", "Put aside"],
    ["old-aside", "Put aside"],
    ["held", "Other project"],
    ["plan", "Harbor · HAR-4 · Away for its critique"],
  ]);
  // Choosing it releases its hold through the bring forward request.
  expect(rows.at(-1)).toMatchObject({ refusal: null, brings: "plan", release: true });
});
