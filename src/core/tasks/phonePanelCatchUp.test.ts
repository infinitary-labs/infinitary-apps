import type { Card } from "@shared/cards";
import type { FeedLine } from "@shared/feed";
import type { ProjectView, TaskBoard, TaskDetail } from "@shared/tasks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { phoneReads } from "../../../ios/Infinitary/CardRuntime/phoneReads";
import { freshDatabase } from "../../../tests/helpers/database";
import { TaskProtocol } from "./taskProtocol";
import { TaskService } from "./taskService";

/**
 * The iPhone app "gets the phone hot really quickly": pages of panels nobody
 * sees no longer hear the computer's updates, and read again once they show
 * (docs/ios.md, "Panels"). The rule a panel is owed then: every value that
 * changed while it was out of sight arrives, the cards a task is shown
 * against included, which no read of the task's own brings.
 */
const gauge = {
  id: "gauge-card",
  taskId: "harbour",
  author: "crewmate",
  title: "Which gauge should the reading come from",
  body: "<p>The north gauge reads 4 cm higher.</p>",
  actions: [
    { id: "north", label: "North gauge" },
    { id: "south", label: "South gauge" },
  ],
  minimized: true,
  createdAt: 1_798_000_000_000,
} as unknown as Card;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("hands a panel's page every value that changed while no update reached it", async () => {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true, now: () => 1000 });
  let cards: Card[] = [];
  const protocol = new TaskProtocol({
    tasks,
    repos: { get: () => undefined },
    cards: { listOpen: () => [], snapshot: () => cards, answerNoteForTask: () => undefined },
    beforePush: () => {},
    now: () => 1000,
    broadcastEvent: () => {},
    emit: () => {},
  });
  tasks.create({ id: "harbour", title: "Read the harbour gauge", prompt: "p", repoId: null });
  const feed: FeedLine[] = [];
  let music = false;
  /** How long the computer takes to answer, by channel: the cards while the other reads are still under way. */
  const answers: Record<string, [number, () => unknown]> = {
    "inf:cards:list": [80, () => cards],
    "inf:tasks:board": [120, () => protocol.board()],
    "inf:tasks:detail": [60, () => protocol.detail("harbour")],
    "inf:projects:list": [60, () => protocol.projects()],
    "inf:feed:recent": [20, () => [...feed]],
    "inf:settings:current": [20, () => ({ "ambient-music": { on: music } })],
  };
  const reads = phoneReads(async (channel) => {
    const [ms, answer] = answers[channel] ?? [0, () => undefined];
    const value = answer();
    await new Promise((done) => setTimeout(done, ms));
    return value;
  });
  const shown = new Map<string, unknown>();
  const stops = (
    [
      ["tasks.board", {}],
      ["tasks.detail", { id: "harbour" }],
      ["projects.list", {}],
      ["feed.recent", {}],
      ["settings.current", { names: ["ambient-music"] }],
    ] as const
  ).map(([name, args]) =>
    reads.executor.subscribe(name, args, {
      onValue: (value) => shown.set(name, value),
      onError: (error) => {
        throw new Error(`${name}: ${error.message}`);
      },
    }),
  );
  const board = () => shown.get("tasks.board") as TaskBoard;
  const row = (id: string) => board().tasks.find((task) => task.id === id);
  try {
    await vi.advanceTimersByTimeAsync(1_000);
    expect(row("harbour")?.title).toBe("Read the harbour gauge");
    expect(row("harbour")?.minimizedCardId).toBeUndefined();

    tasks.create({ id: "tide", title: "Chart the spring tide", prompt: "p", repoId: null });
    cards = [gauge];
    feed.push({ kind: "info", text: "The gauge was read", at: 1_798_000_000_000 });
    music = true;
    reads.resync();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(row("tide")?.title).toBe("Chart the spring tide");
    expect(row("harbour")?.minimizedCardId).toBe("gauge-card");
    expect((shown.get("tasks.detail") as TaskDetail).minimizedCardId).toBe("gauge-card");
    const projects = shown.get("projects.list") as ProjectView[];
    expect(projects[0]?.counts.waitingOnYou).toBe(1);
    expect((shown.get("feed.recent") as FeedLine[]).map((line) => line.text)).toEqual([
      "The gauge was read",
    ]);
    expect(shown.get("settings.current")).toEqual({ "ambient-music": { on: true } });
  } finally {
    for (const stop of stops) stop();
    protocol.dispose();
    db.close();
  }
});
