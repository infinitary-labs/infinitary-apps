/**
 * Formal verification (bounded check). The rule, from an outside report of a
 * task that closed and lost the action its card still offered:
 * "However a task closes, its record names each question about it that
 * nobody had answered, once, and names nothing else. A merge card is such a
 * question unless the close was a merge. A note, and an approval that only
 * reads, ask for nothing that is lost."
 *
 * Every set of the seven kinds of card a task can hold at its close, under
 * every reason a task closes with, runs on the real close (`closeAndPurge`),
 * card stack and task record. The expected names come from `ASKS`, typed
 * from the rule.
 */
import type { Card, CardAction } from "@shared/cards";
import { type TaskClosedReason, taskClosedReasonSchema } from "@shared/tasks";
import { expect, it } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  SETTLE_MERGE,
  setup,
} from "../../../tests/helpers/crewHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { questionsLostBy } from "./lostQuestions";

fakeCrewTimersEachTest();

const CHOOSE: CardAction[] = [
  { id: "yes", label: "Yes", default: true },
  { id: "no", label: "No" },
];
const MERGE: CardAction[] = [{ id: "merge", label: "Merge", default: true, effect: SETTLE_MERGE }];

/** Whether each kind of card is a question the close loses. */
const ASKS = {
  "a crewmate's decision": "always",
  "the first mate's decision": "always",
  "its reviewer's question": "always",
  "an approval to send": "always",
  "a merge card": "unless merged",
  "an approval to read": "never",
  "a note": "never",
} as const;
type Kind = keyof typeof ASKS;
const KINDS = Object.keys(ASKS) as Kind[];
const MERGED: readonly TaskClosedReason[] = ["merged", "landed", "released"];
const DROPPED: readonly TaskClosedReason[] = ["cancelled", "discarded", "failed", "superseded"];

const cardOf = (kind: Kind, taskId: string, at: number): Card => ({
  id: `${taskId}-${KINDS.indexOf(kind)}`,
  taskId: kind === "its reviewer's question" ? `${taskId}r` : taskId,
  ...(kind === "its reviewer's question" ? { reviewTaskId: `${taskId}r` } : {}),
  author:
    kind === "the first mate's decision"
      ? "firstmate"
      : kind.startsWith("an approval")
        ? "host"
        : "crewmate",
  priority: 50,
  title: kind,
  meta: "",
  body: "<p>Choose one.</p>",
  actions: kind === "a note" ? [] : kind === "a merge card" ? MERGE : CHOOSE,
  status: "ready",
  createdAt: at,
});

const askOn = (card: Card) =>
  ({
    id: `ask-${card.id}`,
    at: card.createdAt,
    kind: "integration",
    integration: "notes",
    place: "Notes",
    action: card.title === "an approval to read" ? "find" : "publish",
    effect: card.title === "an approval to read" ? "reads" : "sends",
    input: {},
    card: card.id,
  }) as unknown as NonNullable<TaskDelivery["writeAsks"]>[number];

it("names each unanswered question once, and nothing else, for every set of cards and every close", () => {
  const { supervisor, tasks } = setup(fakeCrewmate());
  let closes = 0;
  for (const reason of taskClosedReasonSchema.options) {
    for (let set = 0; set < 2 ** KINDS.length; set++) {
      const held = KINDS.filter((_, at) => set & (1 << at));
      const id = `t${closes++}`;
      seedTask(tasks, { id, title: "Publish the charts", status: "idle" });
      const cards = held.map((kind, at) => cardOf(kind, id, 1_000 + at));
      if (held.includes("its reviewer's question"))
        seedTask(tasks, { id: `${id}r`, title: "Review it", status: "idle", parentId: id });
      const asks = cards.filter((card) => card.author === "host").map(askOn);
      if (asks.length) seedDelivery(tasks, id, { writeAsks: asks });
      for (const card of cards) supervisor.cards.put(card);

      supervisor.settling.closing.closeAndPurge([id], () =>
        tasks.close(id, {
          status: DROPPED.includes(reason) ? "dropped" : "done",
          reason,
          actor: "host",
        }),
      );

      const expected = held.filter(
        (kind) =>
          ASKS[kind] === "always" || (ASKS[kind] === "unless merged" && !MERGED.includes(reason)),
      );
      expect(
        questionsLostBy(tasks, id).map((question) => question.title),
        `${reason}, holding ${held.join(", ") || "nothing"}`,
      ).toEqual(expected);
      supervisor.cards.retireTaskCards(id, reason);
    }
  }
  expect(closes).toBe(10 * 2 ** 7);
});
