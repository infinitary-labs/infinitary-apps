import type { Card } from "@shared/cards";
import type { ConversationRound } from "@shared/conversation";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * A card the captain replied under is its author's turn until the author
 * answers (#1244: "When a thread reply sends the author back to work, the
 * card should stop counting as waiting on the captain"). It keeps its place,
 * its buttons and its count in the stack, reads Answering with the words
 * after that chip where they were (standing direction: "avoid layout shift
 * where possible"), and the conversation's Cards view lists it as answered.
 * Once nobody works on the reply and no answer came, it asks them again.
 */

const REPLIED = "Which launch window should we take?";
const WAITING = "Which plan do we print?";
const WORDS = "Can the second one start a day later?";

/** The shown card's kind, the first chip in its head. */
const kind = () => inShown("[data-card-head-line] > [data-card-kind]").textContent;
/** Where the words after the kind start, in px from the window's left. */
const besideKind = () => inShown("[data-card-meta]").getBoundingClientRect().left;
const pager = () =>
  document.querySelector("[data-card-pager]")?.getAttribute("data-pager-count") ?? null;
const listed = (section: "waiting" | "answered") =>
  [
    ...document.querySelectorAll(
      `[data-conversation-section="${section}"] [data-conversation-card]`,
    ),
  ].map((tile) => tile.textContent);

test("a replied card stays in the stack as Answering and lists under Answered until its author answers", async () => {
  const home = subscribed(await seededHome({ titles: [REPLIED, WAITING] }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  const cards = home["inf:cards:list"] as Card[];
  const replied = cards.find((card) => card.title === REPLIED);
  if (!replied) throw new Error("The seeded home lists no card to reply under");
  const round: ConversationRound = {
    id: "r1",
    at: Date.now(),
    kind: "reply",
    card: { id: replied.id, title: REPLIED, presentation: "decision" },
    you: WORDS,
    answer: null,
  };
  bridge.answer("inf:conversation:thread", { rounds: [round], more: false });
  /** The stack as the core pushes it once the reply lands, and once the author answers. */
  const push = (more: Partial<Card>) =>
    bridge.push(
      "inf:cards",
      cards.map((card) => (card.id === replied.id ? { ...card, ...more } : card)),
    );
  await openSize();
  await openWindow(bridge);
  const card = page.getByRole("region", { name: REPLIED, exact: true });
  const choice = card.getByRole("button", { name: "Use the first" });
  await expect.element(card).toBeVisible();
  await stageAtRest();
  expect(kind()).toBe(m.uiCardKindDecision());
  expect(pager()).toBe("2");
  const atRest = besideKind();

  push({ awaiting: "answer", sentBackAt: Date.now() });
  await expect.poll(kind).toBe(m.uiCardKindAnswering());
  expect(besideKind(), "a reply moves nothing beside the kind").toBe(atRest);
  push({});
  await expect.poll(kind).toBe(m.uiCardKindDecision());
  expect(besideKind(), "nor does its answer").toBe(atRest);

  const sentBackAt = Date.now();
  push({ awaiting: "answer", sentBackAt, unanswered: true });
  await expect
    .poll(kind, { message: "nobody works on the reply any more" })
    .toBe(m.uiCardKindDecision());
  expect(besideKind(), "nor does the end of the work on it").toBe(atRest);
  expect(pager()).toBe("2");

  push({ awaiting: "answer", sentBackAt });
  await expect.poll(kind).toBe(m.uiCardKindAnswering());
  await expect.element(card).toBeVisible();
  await expect.element(choice).toBeEnabled();
  expect(pager()).toBe("2");

  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.getState().openConversation();
  await userEvent.click(page.getByText(m.shellConversationCards(), { exact: true }));
  await expect.poll(() => listed("answered")).toEqual([expect.stringContaining(REPLIED)]);
  expect(listed("waiting")).toEqual([expect.stringContaining(WAITING)]);

  for (const again of [{ awaiting: "answer", sentBackAt, unanswered: true } as const, {}]) {
    push(again);
    await expect.poll(() => listed("waiting").length).toBe(2);
    expect(listed("answered")).toEqual([]);
    push({ awaiting: "answer", sentBackAt });
    await expect.poll(() => listed("answered").length).toBe(1);
  }
});
