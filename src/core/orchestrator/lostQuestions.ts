import { type Card, mergeEffectOf } from "@shared/cards";
import { said } from "@shared/i18n/said";
import { z } from "zod";
import { mergingClose } from "../storage/changeProjection";
import { TaskService } from "../tasks/taskService";
import { asksForAction } from "./integrationAsks";
import { servedCardLine, withReaderDataReminder } from "./readerData";
import { reviewedTaskOf } from "./reviewCard";

/**
 * A question a task's close takes down before anyone answered it
 * (docs/task-record.md, "A question a close takes down"). Its title and
 * choices are saved as agents read them, an unsafe data reader's between
 * their marks, so the record and every answer built from it serve the same
 * words.
 */
const lostQuestionSchema = z.object({
  cardId: z.string(),
  title: z.string(),
  choices: z.array(z.string()),
});
export type LostQuestion = z.infer<typeof lostQuestionSchema>;

type Tasks = Pick<TaskService, "get">;

/**
 * The open cards that ask about a task and would go down with it, oldest
 * first: a crewmate's or the first mate's card with choices, its reviewer's
 * question about it, and an approval card that still holds something to
 * send. A note asks nothing, and a record of a step only the captain can do
 * keeps its own way back (docs/required-actions.md).
 */
export function openQuestionsOf(cards: Iterable<Card>, taskId: string, tasks: Tasks): Card[] {
  const record = tasks.get(taskId);
  if (!record || record.delivery?.captainAction) return [];
  return [...cards]
    .filter(
      (card) =>
        (card.taskId === taskId || reviewedTaskOf(card, tasks) === taskId) &&
        card.actions.length > 0 &&
        (card.author !== "host" || asksForAction(record.delivery?.writeAsks, card.id)),
    )
    .sort((a, b) => a.createdAt - b.createdAt);
}

function questionOf(card: Card, tasks: Tasks): LostQuestion {
  return {
    cardId: card.id,
    title: servedCardLine(tasks, card, card.title),
    choices: card.actions.map((action) => servedCardLine(tasks, card, action.label)),
  };
}

/** The questions a close still to come would take down, as its answer names them. */
export function questionsAtRisk(
  cards: Iterable<Card>,
  taskId: string,
  tasks: Tasks,
): LostQuestion[] {
  return openQuestionsOf(cards, taskId, tasks).map((card) => questionOf(card, tasks));
}

/**
 * Keeps one Activity line for each question the close just took down. It
 * runs inside the close's own write, with the cards read before it: the
 * close strips the asks an approval card listed, which say whether it held
 * an action. A merge answers its merge card, and a reviewer's own question
 * outlives a done close (`CardService.retireTaskCards`), so neither is lost.
 */
export function keepLostQuestions(tasks: TaskService, taskId: string, open: readonly Card[]): void {
  const closed = tasks.get(taskId);
  if (!closed || !TaskService.isClosed(closed)) return;
  for (const card of open) {
    if (mergingClose(closed.closedReason) && card.actions.some((action) => mergeEffectOf(action)))
      continue;
    if (closed.status === "done" && card.taskId === taskId && reviewedTaskOf(card, tasks)) continue;
    const lostQuestion = questionOf(card, tasks);
    tasks.note(taskId, said("recordNoteQuestionLost", { title: lostQuestion.title }), {
      news: true,
      data: { lostQuestion },
    });
  }
}

/**
 * The questions the task's last close took down. A task started again and
 * closed again names only what its newest close took.
 */
export function questionsLostBy(
  tasks: Pick<TaskService, "get" | "eventsOfKinds">,
  taskId: string,
): LostQuestion[] {
  const closedAt = tasks.get(taskId)?.closedAt;
  if (closedAt == null) return [];
  return tasks.eventsOfKinds(taskId, ["note"]).flatMap((event) => {
    if (event.at < closedAt) return [];
    const kept = lostQuestionSchema.safeParse(event.data?.lostQuestion);
    return kept.success ? [kept.data] : [];
  });
}

/** What a close's answer adds about the questions it takes down; empty when it takes none. */
export function lostQuestionsText(questions: readonly LostQuestion[]): string {
  if (questions.length === 0) return "";
  const one = questions.length === 1;
  const named = questions
    .map(
      ({ cardId, title, choices }) =>
        `"${title}" (card ${cardId}; choices: ${choices.map((choice) => `"${choice}"`).join(", ")})`,
    )
    .join("; ");
  return withReaderDataReminder(
    // i18n-exempt: served to the first mate after its close's answer, never shown to a person
    `This takes down ${one ? "a question" : `${questions.length} questions`} the captain had not answered: ${named}. If ${one ? "it still matters, ask it" : "any still matters, ask it"} again on a card.`,
  );
}
