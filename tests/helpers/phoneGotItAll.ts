import type { Core } from "@core/index";
import { seedTask } from "@core/tasks/seedTask";
import type { RiskDeclaration } from "@shared/cards";
import { uiCardGotItAll } from "@shared/i18n/messages.generated";
import { clearPhoneCards } from "./phoneCrewCards";
import { seedDelivery } from "./taskDelivery";

const MERGED = [
  "The tide table is on the website",
  "The crane booking form is merged",
  "The harbour fees page is merged",
];
const ASIDE = "The night backup fix is merged";
const DRAFTED = "The mooring map is redrawn";
const TALKED = "The pier lights switch is merged";
const OTHER = "The storm drill is on Friday";
const DECISION = "Which berth should the ferry take?";
const ANSWER = "The launch window opens at 6 in the morning";
/** The newest card comes last: its notice sits over Tasks. */
const CARDS = [...MERGED, ASIDE, DRAFTED, TALKED, OTHER, DECISION, ANSWER];
/** Work that merged and closed its task; the merge of the one put aside kept its task open. */
const CLOSED = [...MERGED, DRAFTED, TALKED];

/** What a merge card declares, which makes a card with no choices its merge's story note. */
const RISK: RiskDeclaration = {
  blast: { level: "low", why: "The night backup alone" },
  behavior: { level: "low", why: "Backs up the files it missed" },
  undo: { level: "low", why: "A revert restores the old backup" },
  evidence: { level: "medium", why: "One backup restored whole" },
  sensitivity: { level: "low", why: "No sign-in or personal data" },
  novelty: { level: "low", why: "Edits the existing backup" },
  deps: { level: "low", why: "Nothing added" },
};

const taskId = (title: string) => `got-it-all-${CARDS.indexOf(title)}`;

/**
 * Issue #3258's phone parts: four notes about merged work that need nothing
 * but a Got it, one of them put aside, beside the five cards one press must
 * leave: a merged note with words not sent yet, one with a line in its
 * thread, a note about work that did not merge, a decision, and a saved
 * answer whose Done closes its task. Each is raised as a crewmate raises it.
 * Answers the button's words for the four, for the three others while the
 * iPhone's part writes a comment on one (`commented`) and for that last one,
 * the titles that stay, and the newest card's, whose notice sits over Tasks.
 */
async function seedNotes(core: Core) {
  await clearPhoneCards(core);
  const { supervisor, tasks } = core.services;
  const { cards } = supervisor;
  const ids = new Map<string, string>();
  for (const title of CARDS) {
    const task = seedTask(tasks, {
      id: taskId(title),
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
        ...(title === ASIDE ? { risk: { declared: RISK } } : {}),
        ...(title === ANSWER ? { answering: true } : {}),
      },
      title,
    );
    ids.set(title, id);
    cards.closeOut({ kind: "crewmate", taskId: task.id }, "idle");
    if (title === ASIDE || CLOSED.includes(title))
      seedDelivery(tasks, task.id, { ci: "merged", ciAt: Date.now() });
    if (CLOSED.includes(title))
      tasks.close(task.id, { status: "done", reason: "merged", actor: "host" });
  }
  await core.dispatch("inf:cards:minimize", [ids.get(ASIDE)!, true]);
  cards.addMessage(ids.get(TALKED)!, "crewmate", "The old switch still works until Monday.");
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
    button: uiCardGotItAll({ count: MERGED.length + 1 }),
    commented: MERGED[0],
    others: uiCardGotItAll({ count: MERGED.length }),
    last: uiCardGotItAll({ count: 1 }),
    stays: [DRAFTED, TALKED, OTHER, DECISION, ANSWER].toSorted(),
    newest: ANSWER,
  };
}

/** What the computer holds once the press landed: the cards still open, and any task the press closed. */
async function afterPress(core: Core, until: (met: () => boolean) => Promise<void>) {
  const open = () => core.services.supervisor.cards.snapshot().map((card) => card.title);
  await until(() => !open().some((title) => [...MERGED, ASIDE].includes(title)));
  const closed = CARDS.filter(
    (title) => !CLOSED.includes(title) && core.services.tasks.get(taskId(title))?.closedAt != null,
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
