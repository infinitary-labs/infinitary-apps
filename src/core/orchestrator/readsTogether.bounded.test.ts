/**
 * Formal verification, bounded: which notes one press for every note about
 * merged work may take (`NoteDone.together`). The rule, from issue #3258 and
 * its maintainers' answer, which welcomes an action that "takes only notes
 * about work that already merged" and "leaves out threads, unsent words and
 * anything that still needs a press": a card carries the mark if and only if
 * it is a note about work that already merged, with nothing in its thread, no
 * step or question for the person, and no answer owed by its author. A saved
 * answer, whose Done closes its open task, never carries it.
 *
 * Every combination of the values below is put on a real CrewSupervisor over
 * a real database, and read from the snapshot every window and phone gets.
 * What a window or phone still holds unsent is each surface's own check.
 */

import type { Card, CardMessageWho } from "@shared/cards";
import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  METER_ACTION,
  METER_RISK,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { heldStoryNote } from "../../../tests/helpers/heldStoryNote";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";

fakeCrewTimersEachTest();

const RAISED_AT = Date.UTC(2027, 0, 5, 9, 30);
const HOUR = 3_600_000;

/**
 * What became of the work, and whether a story note, any other note or a
 * task's answer on it is then a merge note. An answer waits for its Done until
 * its task closes; closed by its merge, the task leaves an ordinary note.
 */
const WORK = [
  { name: "not merged", story: false, other: false, answer: false },
  {
    name: "merged after the note, kept open",
    mergedAt: RAISED_AT + HOUR,
    story: true,
    other: false,
    answer: false,
  },
  {
    name: "merged before the note, kept open",
    mergedAt: RAISED_AT - HOUR,
    story: false,
    other: false,
    answer: false,
  },
  {
    name: "closed by its merge",
    mergedAt: RAISED_AT + HOUR,
    closes: "merged",
    story: true,
    other: true,
    answer: true,
  },
  {
    name: "finished without a merge",
    closes: "finished",
    story: false,
    other: false,
    answer: false,
  },
  { name: "dropped", closes: "discarded", story: false, other: false, answer: false },
] as const;
const CARDS: { name: string; tells: "story" | "other" | "answer" | "never"; is: Partial<Card> }[] =
  [
    { name: "a story note", tells: "story", is: { risk: { declared: METER_RISK } } },
    { name: "a crewmate's note", tells: "other", is: {} },
    { name: "the first mate's note", tells: "other", is: { author: "firstmate" } },
    {
      name: "a decision",
      tells: "never",
      is: { actions: [{ id: "keep", label: "Keep it", default: true }] },
    },
    {
      name: "a story note with a step",
      tells: "never",
      is: { risk: { declared: METER_RISK }, requiredActions: [METER_ACTION] },
    },
    { name: "a note that asks", tells: "never", is: { asking: true } },
    {
      name: "an answer with a story",
      tells: "answer",
      is: { risk: { declared: METER_RISK }, answering: true },
    },
  ];
const THREADS: { name: string; lines: CardMessageWho[] }[] = [
  { name: "no thread", lines: [] },
  { name: "the person's line", lines: ["captain"] },
  { name: "a line and its answer", lines: ["captain", "crewmate"] },
  { name: "its author's line", lines: ["crewmate"] },
];
const WAITS: { name: string; is: Partial<Card> }[] = [
  { name: "nothing owed", is: {} },
  { name: "an answer owed", is: { awaiting: "answer", sentBackAt: RAISED_AT } },
  { name: "closing out", is: { awaiting: "close-out" } },
  { name: "answered and not yet back", is: { sentBackAt: RAISED_AT } },
];

it("marks exactly the notes about merged work that need nothing else, in every combination", () => {
  vi.setSystemTime(RAISED_AT);
  const { supervisor, tasks, cardStore } = setup(fakeCrewmate());
  const expected = new Map<string, boolean>();
  const names = new Map<string, string>();
  for (const work of WORK)
    for (const card of CARDS)
      for (const thread of THREADS)
        for (const wait of WAITS) {
          // Only the newest card of a task that is to answer can be its saved answer, so each card has its own task.
          const taskId = `work-${expected.size}`;
          const id = `card-${taskId}-note`;
          names.set(id, [work.name, card.name, thread.name, wait.name].join(", "));
          seedTask(tasks, {
            id: taskId,
            title: work.name,
            status: "idle",
            ...(card.is.answering ? { shape: { kind: "research", deliverable: "answer" } } : {}),
          });
          if ("mergedAt" in work)
            seedDelivery(tasks, taskId, { ci: "merged", ciAt: work.mergedAt });
          if ("closes" in work)
            tasks.close(taskId, {
              status: work.closes === "discarded" ? "dropped" : "done",
              reason: work.closes,
              actor: "host",
            });
          supervisor.cards.put({
            id,
            title: "The upload survives a restart",
            body: "<p>The upload survives a restart.</p>",
            author: "crewmate",
            meta: "crewmate",
            taskId,
            priority: 20,
            status: "ready",
            actions: [],
            createdAt: RAISED_AT,
            ...card.is,
            ...wait.is,
          });
          for (const who of thread.lines)
            cardStore.appendMessage({ cardId: id, who, text: "Does this keep old receipts?" });
          expected.set(
            id,
            card.tells !== "never" &&
              work[card.tells] &&
              thread.lines.length === 0 &&
              wait.name === "nothing owed",
          );
        }
  const shown = supervisor.cards.snapshot();
  const wrong = shown
    .filter((card) => (card.noteDone?.together === true) !== expected.get(card.id))
    .map((card) => names.get(card.id));
  expect(wrong).toEqual([]);
  expect(shown.length).toBe(6 * 7 * 4 * 4);
  // While its task is open, a saved answer's own button closes that task.
  const closing = shown
    .filter((card) => card.noteDone?.closesTask)
    .map((card) => names.get(card.id));
  expect(closing).toContain(
    "merged after the note, kept open, an answer with a story, no thread, nothing owed",
  );
  // The story note of either merge, and each other note of the work its merge closed.
  expect([...expected.values()].filter(Boolean).length).toBe(5);
});

// The issue's own case: work merges on its own and leaves its note. The mark reaches every window as the merge lands.
it.each(["stays open", "closes"])(
  "sends the mark with the note a merge leaves, when its task %s",
  async (way) => {
    const { supervisor, tasks, taskId, note, cardBroadcasts } = await heldStoryNote();
    expect(note()?.noteDone?.together).toBeUndefined();
    const settle = supervisor.settling.locks.claim(taskId, "merge-pr");
    tasks.delivery.recordChangeEvidence(taskId, { ci: "merged", ciAt: Date.now() });
    if (way === "closes")
      await supervisor.settling.closing.closeTask(taskId, {
        status: "done",
        reason: "merged",
        actor: "host",
        text: "Merged #1.",
      });
    settle.release();
    await tick();
    const sent = cardBroadcasts.at(-1)?.find((card) => card.id === note()?.id);
    expect(sent?.awaiting).toBeUndefined();
    expect(sent?.noteDone).toMatchObject({ closesTask: false, together: true });

    // A line nobody asked for changes no hold, so only its own push can take the mark off.
    supervisor.cards.addMessage(note()?.id ?? "", "crewmate", "Old receipts are kept too.");
    await tick();
    const answered = cardBroadcasts.at(-1)?.find((card) => card.id === note()?.id);
    expect(answered?.noteDone).toMatchObject({ closesTask: false });
    expect(answered?.noteDone?.together).toBeUndefined();
  },
);
