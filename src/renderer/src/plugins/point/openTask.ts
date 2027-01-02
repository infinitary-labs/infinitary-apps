import { isReadyDecision } from "@shared/cardStanding";
import { type Card, onStage } from "@shared/cards";
import { boardRowIdSchema, minimizedRowId } from "@shared/rowIds";
import { waitsOnCaptain } from "@shared/stepWaits";
import type { TaskView } from "@shared/tasks";
import { presentTask } from "@shared/taskWaiting";
import { z } from "zod";
import { bringForwardHeld } from "../../app/bringForwardHeld";
import { pressesSoFar } from "../../app/presses";
import {
  conversationShown,
  heldEntryId,
  isHeldEntry,
  shownEntry,
  sideBySide,
} from "../../app/stack";
import { focusedColumn } from "../../app/stage/columnFocus";
import { useShellStore } from "../../app/store";
import { boardOnScreen, searchedTask } from "../reads/appExecutor";

/** A pointing gesture at a task: it opens its waiting decision, or its record. */
export const openTaskValueSchema = z.strictObject({
  taskId: boardRowIdSchema,
  cardId: z.string().min(1).max(128).optional(),
});
export type OpenTaskValue = z.infer<typeof openTaskValueSchema>;
export type OpenTaskTarget = {
  focusCard: (cardId: string, since?: number) => boolean;
  openRecord: (taskId: string) => void;
};
export type OpenTaskOutcome = "card" | "record";

/**
 * The named card forward while the stack still holds it; otherwise the
 * task's record at the front of the stack. `since` is the captain's
 * presses counted when he pointed (app/presses.ts): the card takes focus
 * only if he began none since.
 */
export function openTaskOn(
  value: unknown,
  target: OpenTaskTarget,
  since?: number,
): OpenTaskOutcome {
  const parsed = openTaskValueSchema.safeParse(value);
  if (!parsed.success) throw new Error(`open: ${parsed.error.message}`);
  const { taskId, cardId } = parsed.data;
  if (cardId && target.focusCard(cardId, since)) return "card";
  target.openRecord(taskId);
  return "record";
}

/**
 * A required action the captain put off with Not now, or one presented and
 * since hidden (docs/task-record.md): its row stays under Waiting on you
 * with no open card, and the one typed show-card operation puts its card
 * up again, as the record's Show the card does. One still blocked by its
 * prerequisites has no card to show, and the operation would refuse it.
 */
function showableRequiredAction(detail: Pick<TaskView, "status" | "requiredAction">): boolean {
  const state = detail.requiredAction?.state;
  return detail.status === "open" && (state === "ready" || state === "deferred");
}

type TaskCards = Pick<TaskView, "id" | "waitingCardId">;
const cardOfTask = (task: TaskCards, card: Card): boolean =>
  card.taskId === task.id || card.id === task.waitingCardId;

/** These cards once a press has brought back what this task has put aside, and which those were. */
function withBroughtBack(task: TaskCards, cards: readonly Card[]) {
  const broughtBack = new Set<string>();
  const back = cards.map((card) => {
    if (!card.minimized || !cardOfTask(task, card)) return card;
    broughtBack.add(card.id);
    const { minimized: _aside, ...shown } = card;
    return shown;
  });
  return { back, broughtBack };
}

/**
 * What a press on this task's row shows, without changing anything: a card,
 * `"asks"` when the home has to put one up first, or null for its record.
 */
function shownByRow(task: TaskView, cards: readonly Card[]): { cardId: string } | "asks" | null {
  const { back, broughtBack } = withBroughtBack(task, cards);
  const { waitingCardId } = presentTask(task, back);
  if (!waitingCardId && (showableRequiredAction(task) || task.awayCardId)) return "asks";
  const cardId = waitingCardId ?? newestTaskCard(task, back, broughtBack)?.id;
  return cardId ? { cardId } : null;
}

const taskOnScreen = (taskId: string): TaskView | undefined =>
  boardOnScreen()?.tasks.find((task) => task.id === taskId) ?? searchedTask(taskId);

/**
 * The put-aside card `openTask` would show for a press on this task, or null
 * when the press shows anything else: a card already on the stack, a card it
 * has to ask for first, or the record. Read by what prepares that card ahead
 * of the press (./pointedCard.ts).
 */
export function putAsideCardOf(taskId: string): string | null {
  const { cards } = useShellStore.getState();
  const standalone = cards.find((card) => card.minimized && minimizedRowId(card.id) === taskId);
  if (standalone) return standalone.id;
  const task = taskOnScreen(taskId);
  const shown = task ? shownByRow(task, cards) : null;
  if (shown === null || shown === "asks") return null;
  return cards.find((card) => card.id === shown.cardId)?.minimized ? shown.cardId : null;
}

/**
 * Tasks rows and board tiles restore put-aside cards, then show the waiting
 * decision, a deferred required action, a card away for its critique or advice,
 * the newest showable card, or the record. A card its author ended counts as
 * showable only for the press that brings it back.
 * Use the task already presented to the row; bringing a held card forward
 * does not wait for a task lookup, and one put aside comes back at the press
 * (primitives/predicted-changes.md), or the window says why it did not. A task key
 * comes here only while its task waits (`openTaskFromKey`), with the row it was
 * drawn from as `known`, and from the conversation with where its card opens as `target`.
 */
export async function openTask(
  value: OpenTaskValue,
  since = pressesSoFar(),
  known?: TaskView,
  target?: OpenTaskTarget,
): Promise<void> {
  const shell = useShellStore.getState();
  const standalone = shell.cards.find(
    (card) => card.minimized && minimizedRowId(card.id) === value.taskId,
  );
  if (standalone) {
    if (!(await shell.bringBackCards([standalone.id]))) return;
    shell.focusCard(standalone.id, since);
    return;
  }
  let detail =
    taskOnScreen(value.taskId) ?? known ?? (await window.infinitary.tasks.detail(value.taskId));
  const cards = useShellStore.getState().cards;
  const { broughtBack } = withBroughtBack(detail, cards);
  if (broughtBack.size && !(await shell.bringBackCards([...broughtBack]))) return;
  let { waitingCardId } = presentTask(detail, useShellStore.getState().cards);
  if (!waitingCardId && showableRequiredAction(detail)) {
    const shown = await window.infinitary.task.run(value.taskId, "show-card");
    if (shown.ok) {
      detail = await window.infinitary.tasks.detail(value.taskId);
      // The step's own card, before any other the task has up.
      const cards = useShellStore.getState().cards;
      const step = cards.find((card) => card.id === detail.waitingCardId && isReadyDecision(card));
      waitingCardId = step?.id ?? presentTask(detail, cards).waitingCardId;
    }
  }
  // A card away for its critique or advice comes forward early from its task's row
  // (docs/delivery-rigor.md, "Critiquing a plan").
  if (!waitingCardId && detail.awayCardId) {
    const away = detail.awayCardId;
    if (await bringForwardHeld(away)) waitingCardId = away;
  }
  openTaskOn(
    {
      taskId: value.taskId,
      cardId:
        waitingCardId ?? newestTaskCard(detail, useShellStore.getState().cards, broughtBack)?.id,
    },
    target ?? useShellStore.getState(),
    since,
  );
}

function newestTaskCard(
  task: TaskCards,
  cards: readonly Card[],
  broughtBack: ReadonlySet<string>,
): Card | undefined {
  return cards.reduce<Card | undefined>(
    (newest, card) =>
      cardOfTask(task, card) &&
      card.status === "ready" &&
      (!card.ended || broughtBack.has(card.id)) &&
      onStage(card) &&
      (!newest || card.createdAt > newest.createdAt)
        ? card
        : newest,
    undefined,
  );
}

/**
 * Where a key pressed in the conversation opens its card: in front of the
 * conversation, which Esc and Hide return to, as a card a tile there opens.
 * One that closed while the card was on its way gets the card alone.
 */
const overConversation: OpenTaskTarget = {
  focusCard: (cardId, since) => {
    const shell = useShellStore.getState();
    return shell.openCardFromConversation(cardId, since) || shell.focusCard(cardId, since);
  },
  openRecord: (taskId) => useShellStore.getState().openRecord(taskId),
};

/** What a card, a record or a past card is drawn in on the stage. */
const CARD_SURFACE = "[data-card-presentation]";

/**
 * A press that names a task - its key anywhere, a part's row, its crewmate on
 * the stage, an Activity line. While the task waits on the captain it does
 * what the task's row does, unless what waits is the very card the press was
 * on (`at`, the element pressed). Otherwise it opens the task's record, and
 * Hide returns to the card that was shown.
 */
export async function openTaskFromKey(
  task: Pick<TaskView, "id"> & Partial<TaskView>,
  at: Element | null = null,
  since = pressesSoFar(),
): Promise<void> {
  const shell = useShellStore.getState();
  const from = shownEntry(shell);
  if (shell.view !== "home") shell.setView("home");
  const inColumn = sideBySide(shell) && focusedColumn() === "conversation";
  const inConversation = inColumn || conversationShown(shell);
  const pressedOn = !inConversation && at?.closest(CARD_SURFACE) ? from?.id : undefined;
  const row = taskOnScreen(task.id) ?? (task.status === undefined ? undefined : (task as TaskView));
  if (row && waitsOnCaptain(presentTask(row, shell.cards))) {
    const shown = shownByRow(row, shell.cards);
    const waits = shown === "asks" ? (row.requiredAction?.cardId ?? row.awayCardId) : shown?.cardId;
    if (shown && (waits === undefined || waits !== pressedOn))
      return openTask(
        { taskId: task.id },
        since,
        row,
        inConversation ? overConversation : undefined,
      );
  }
  // A key pressed in the conversation's column leaves the keyboard on the key there; Esc would
  // then close the conversation rather than the record, so the card's column takes it, as it does
  // when a conversation tile opens a card.
  shell.openRecord(task.id, from && !isHeldEntry(from) ? { cardId: from.id } : undefined);
  if (inColumn) useShellStore.getState().focusColumn("stack");
}

/**
 * A record's Builds on row: the past card, or the record when no card there
 * was answered, opened from this record. `cards.showPast` would open it in
 * every window with no way back, so the row opens it in its own.
 */
export function openBuildsOn(own: string, basis: { id: string; cardId?: string }): void {
  const shell = useShellStore.getState();
  const from = { cardId: heldEntryId({ taskId: own }) };
  if (basis.cardId) shell.openPastCard(basis.cardId, from);
  else shell.openRecord(basis.id, from);
}
