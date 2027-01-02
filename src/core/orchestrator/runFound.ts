/**
 * What one automation run keeps when a turn ends (docs/automation.md, "Deliveries").
 * Closing words are the found line only for one run and no message. Otherwise
 * the line is built here, so an answer to a message is not copied onto every run.
 */

/** A card row, open or closed. A closed card is gone from `get` and still held by `stored`. */
export function storedCard<T extends { title?: string; taskId?: string }>(
  cards: { get(id: string): T | undefined; stored(id: string): T | undefined },
  id: string,
): T | undefined {
  return cards.get(id) ?? cards.stored(id);
}

/**
 * The task a card is filed on. A card that files its own task keeps no task id
 * on the card row, so the filing record is what names it once and keeps it on the run.
 */
export function filedCardTask(
  cardId: string,
  cards: {
    get(id: string): { taskId?: string } | undefined;
    stored(id: string): { taskId?: string } | undefined;
  },
  filedFor: (cardId: string) => string | undefined,
): string | undefined {
  return storedCard(cards, cardId)?.taskId ?? filedFor(cardId);
}

export function runWorkWords(
  kind: "task" | "card",
  id: string,
  cards: {
    get(id: string): { title?: string } | undefined;
    stored(id: string): { title?: string } | undefined;
  },
  taskOf: (id: string) => { key: string; title: string } | undefined,
): string | undefined {
  if (kind === "card") {
    const title = storedCard(cards, id)?.title?.trim();
    return title || undefined;
  }
  const task = taskOf(id);
  const title = task?.title?.trim();
  return task && title ? `${task.key} ${title}`.trim() : undefined;
}

/**
 * A line History can show when closing words are not this run's, built from its own tasks and cards.
 * A card filed on a listed task is already named by that task, so the line names it once.
 * A card or task with no title is left out, never shown as its id.
 */
export function foundFromWork(
  tasks: readonly string[],
  cards: readonly string[],
  words?: (kind: "task" | "card", id: string) => string | undefined,
  cardTask?: (cardId: string) => string | undefined,
): string | undefined {
  const label = (kind: "task" | "card", id: string): string | undefined => {
    const titled = words?.(kind, id)?.trim();
    if (words) return titled || undefined;
    const idLine = id.trim();
    return idLine || undefined;
  };
  const taskLines = tasks.map((id) => label("task", id)).filter((line) => line !== undefined);
  const cardLines = cards
    .filter((id) => {
      const taskId = cardTask?.(id);
      return taskId === undefined || !tasks.includes(taskId);
    })
    .map((id) => label("card", id))
    .filter((line) => line !== undefined);
  const lines = [...taskLines, ...cardLines];
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/** Cards this run's own work raised: one noted while answering it, or one filed on a task it led to. */
export function cardsOfRun(
  noted: readonly string[],
  tasks: readonly string[],
  shown: readonly string[],
  cardTask?: (cardId: string) => string | undefined,
): string[] {
  const onTasks = shown.filter((cardId) => {
    const taskId = cardTask?.(cardId);
    return taskId !== undefined && tasks.includes(taskId);
  });
  return [...new Set([...noted, ...onTasks])];
}

/** Cards and older tasks worked while answering one run, kept per Scheduler until the turn settles. */
export class RunTurnNotes {
  private readonly cards = new Map<number, string[]>();
  private readonly tasks = new Map<number, string[]>();

  noteCard(runId: number, cardId: string): void {
    const list = this.cards.get(runId) ?? [];
    if (!list.includes(cardId)) this.cards.set(runId, [...list, cardId]);
  }

  noteTask(runId: number, taskId: string): void {
    const list = this.tasks.get(runId) ?? [];
    if (!list.includes(taskId)) this.tasks.set(runId, [...list, taskId]);
  }

  cardsOf(runId: number): readonly string[] {
    return this.cards.get(runId) ?? [];
  }

  tasksOf(runId: number): readonly string[] {
    return this.tasks.get(runId) ?? [];
  }

  clear(): void {
    this.cards.clear();
    this.tasks.clear();
  }
}

/** Tasks belonging to one settled run: noted for it, started by it, or touched in a sole run. */
export function tasksOfRun(
  run: { id: number; scheduleId: string },
  touched: readonly string[],
  noted: readonly string[],
  sole: boolean,
  startedAt: number,
  startedBy?: (taskId: string) => { ruleId: string; run?: number; at: number } | undefined,
): string[] {
  const kept = touched.filter((task) => {
    if (noted.includes(task)) return true;
    const started = startedBy?.(task);
    if (started?.run !== undefined)
      return started.ruleId === run.scheduleId && started.run === run.id;
    if (sole) return true;
    return started?.ruleId === run.scheduleId && started.at >= startedAt;
  });
  for (const task of noted) if (!kept.includes(task)) kept.push(task);
  return kept;
}

/** Updated tasks and Found line when a late command's task lands on an already-handled run. */
export function settledRunWithTask(
  run: { tasks: readonly string[]; cards: readonly string[]; found?: string },
  taskId: string,
  words?: (kind: "task" | "card", id: string) => string | undefined,
  cardTask?: (cardId: string) => string | undefined,
): { tasks: string[]; found?: string } | undefined {
  if (run.tasks.includes(taskId)) return undefined;
  const tasks = [...run.tasks, taskId];
  const prior = foundFromWork(run.tasks, run.cards, words, cardTask);
  const found =
    !run.found || run.found === prior
      ? foundFromWork(tasks, run.cards, words, cardTask)
      : run.found;
  return { tasks, found };
}

/** The found line this run keeps: closing words only for one run and no message, else the built line. */
export function foundLine(
  sole: boolean,
  said: string | undefined,
  tasks: readonly string[],
  cards: readonly string[],
  words?: (kind: "task" | "card", id: string) => string | undefined,
  cardTask?: (cardId: string) => string | undefined,
): string | undefined {
  const built = foundFromWork(tasks, cards, words, cardTask);
  return sole ? said || built : built;
}

type TurnRunHost = {
  decisions: { current(): unknown; noteCard(cardId: string): void };
  asks: { actionRun(): { run?: number } | undefined };
};

export function noteTurnCard(
  host: TurnRunHost,
  scheduler: { noteRunCard(runId: number, cardId: string): void } | undefined,
  cardId: string,
  shown: boolean,
): void {
  if (!host.decisions.current()) return;
  host.decisions.noteCard(cardId);
  if (!shown) return;
  const run = host.asks.actionRun();
  if (run?.run !== undefined) scheduler?.noteRunCard(run.run, cardId);
}

export function noteTurnTask(
  host: TurnRunHost,
  scheduler: { noteRunTask(runId: number, taskId: string): void } | undefined,
  taskId: string,
): void {
  if (!host.decisions.current()) return;
  const run = host.asks.actionRun();
  if (run?.run !== undefined) scheduler?.noteRunTask(run.run, taskId);
}
