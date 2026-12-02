import { escapeHtml } from "@shared/cardBodyMarkup";
import type { NoteDone } from "@shared/cardLeave";
import type { Card } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { DomUtils, parseDocument } from "htmlparser2";
import { routineChoiceResult } from "../prompts/routineChoiceResult";
import type { DeclaredCardInput } from "../session/tools";
import type { CardService } from "./cardService";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

const ROUTINE_RECEIPT_ID = ":routine-choice-receipt";
const routineFields = new Set(["title", "body", "actions", "id", "taskId", "width"]);
const proseTags = new Set([
  "p",
  "br",
  "strong",
  "em",
  "b",
  "i",
  "code",
  "pre",
  "ol",
  "ul",
  "li",
  "h2",
  "h3",
  "h4",
  "blockquote",
]);

function routineRecommendation(input: DeclaredCardInput) {
  const selected = input.actions.filter((action) => action.default);
  if (selected.length !== 1 || !selected[0]?.routine || !selected[0].label || selected[0].declines)
    return;
  if (
    input.actions.some((action) =>
      Object.keys(action).some(
        (key) => !["id", "label", "default", "routine", "declines"].includes(key),
      ),
    )
  )
    return;
  if (Object.entries(input).some(([key, value]) => value !== undefined && !routineFields.has(key)))
    return;
  const markup = parseDocument(input.body);
  if (
    DomUtils.findOne(
      (tag) => !proseTags.has(tag.name) || Object.keys(tag.attribs).length > 0,
      markup.children,
    )
  )
    return;
  return selected[0];
}

export function chooseRoutine(
  cards: CardService,
  options: Pick<CrewSupervisorOptions, "tasks" | "routineChoiceMode">,
  id: string,
  input: DeclaredCardInput,
): string | undefined {
  const mode = options.routineChoiceMode?.() ?? "ask";
  if (mode === "ask") return;
  const proposed = routineRecommendation(input);
  if (!proposed) return;
  const card = cards.get(id);
  if (
    !card ||
    card.author === "host" ||
    card.reviewTaskId ||
    card.attachment ||
    card.risk ||
    card.requiredActions ||
    card.afterMerge ||
    card.asking ||
    card.answering ||
    card.designOnly ||
    card.continues ||
    card.holdsPlace ||
    card.sentBackAt !== undefined
  )
    return;
  const chosen = card.actions.find((action) => action.id === proposed.id && action.default);
  if (
    !chosen ||
    card.actions.some(
      (action) => action.effect || action.danger || action.care || action.until || action.passes,
    )
  )
    return;
  const task = card.taskId ? options.tasks.get(card.taskId) : undefined;
  if (
    task &&
    (task.kind !== "work" || task.shape?.kind === "review" || task.delivery?.captainAction)
  )
    return;
  cards.resolve(card, chosen.id, chosen.id, undefined, "firstmate", { source: "host" });
  if (mode === "show") showRoutineChoice(cards, card, chosen.label);
  return routineChoiceResult(chosen);
}

function showRoutineChoice(cards: CardService, card: Card, label: string): void {
  const receipt = {
    id: `${card.id}${ROUTINE_RECEIPT_ID}`,
    author: card.author,
    title: card.title,
    meta: card.meta,
    ...(card.taskId ? { taskId: card.taskId } : {}),
    priority: card.priority,
    body: `<p><strong>${escapeHtml(m.pastEndingFirstmateChose({ label }))}</strong></p>${card.body}`,
    status: "ready" as const,
    actions: [],
    createdAt: card.createdAt,
  };
  cards.put(receipt);
}

export function routineReceiptButton(card: Card): NoteDone | undefined {
  if (!card.id.endsWith(ROUTINE_RECEIPT_ID)) return;
  return { label: m.recordContinue(), restWords: m.recordContinue(), closesTask: false };
}
