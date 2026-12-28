import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import { uiCardGotItAll } from "@shared/i18n/messages.generated";
import { clearPhoneCards } from "./phoneCrewCards";

const NOTES = [
  "The tide table is on the website",
  "The crane booking moved to Tuesday",
  "The harbour fees are paid",
];
const ASIDE = "The night backup ran";
const DRAFTED = "The mooring map is redrawn";
const DECISION = "Which berth should the ferry take?";
const ANSWER = "The launch window opens at 6 in the morning";

const taskId = (index: number) => `got-it-all-${index}`;

/**
 * Issue #3258's phone parts: four notes that need nothing but a Got it, one of them put aside, beside the three cards
 * one press must leave: a decision, a saved answer whose Done closes its task, and a note with words not sent yet.
 * Each is raised as a crewmate raises it. Answers the button's words for the four, for the three others while the
 * iPhone's part writes a comment on one (`commented`) and for that last one, the titles that stay, and the newest
 * card's, whose notice sits over Tasks.
 */
async function seedNotes(core: Core) {
  await clearPhoneCards(core);
  const cards = core.services.supervisor.cards;
  const ids = new Map<string, string>();
  [...NOTES, ASIDE, DRAFTED, DECISION, ANSWER].forEach((title, index) => {
    const task = seedTask(core.services.tasks, {
      id: taskId(index),
      title,
      status: "idle",
      ...(title === ANSWER ? { shape: { kind: "research", deliverable: "answer" } } : {}),
    });
    const id = cards.emitCrewmateCard(
      task.id,
      {
        id: "report",
        title,
        body: `<p>${title}.</p>`,
        actions:
          title === DECISION
            ? [
                { id: "north", label: "North berth", default: true },
                { id: "south", label: "South berth" },
              ]
            : [],
        ...(title === ANSWER ? { answering: true } : {}),
      },
      title,
    );
    ids.set(title, id);
    cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
  });
  await core.dispatch("inf:cards:minimize", [ids.get(ASIDE)!, true]);
  const drafted = cards.snapshot().find((card) => card.id === ids.get(DRAFTED))!;
  await core.dispatch("inf:cards:draft", [
    drafted.id,
    {
      since: 0,
      ...(drafted.lifecycleId ? { lifecycle: drafted.lifecycleId } : {}),
      words: "Does it show the new pier?",
    },
  ]);
  return {
    button: uiCardGotItAll({ count: NOTES.length + 1 }),
    commented: NOTES[0],
    others: uiCardGotItAll({ count: NOTES.length }),
    last: uiCardGotItAll({ count: 1 }),
    stays: [DRAFTED, DECISION, ANSWER].toSorted(),
    newest: ANSWER,
  };
}

/** What the computer holds once the press landed: the cards still open, and any of the tasks that closed. */
async function afterPress(core: Core, until: (met: () => boolean) => Promise<void>) {
  const open = () => core.services.supervisor.cards.snapshot().map((card) => card.title);
  await until(() => !open().some((title) => [...NOTES, ASIDE].includes(title)));
  const closed = Array.from({ length: NOTES.length + 4 }, (_, index) => taskId(index)).filter(
    (id) => core.services.tasks.get(id)?.closedAt != null,
  );
  return { open: open().toSorted(), closed };
}

/** One control request of this part, or undefined for one it does not own. */
export async function gotItAllCommand(
  core: Core,
  until: (met: () => boolean) => Promise<void>,
  command: string,
): Promise<unknown> {
  if (command === "got-it-all-fixture") return await seedNotes(core);
  return command === "got-it-all-wait" ? await afterPress(core, until) : undefined;
}
