import type { Card } from "@shared/cards";
import type { ConversationRound } from "@shared/conversation";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Intent: issue #869, "No row under Answered, and no card row in Everything,
 * carries a label that reads as waiting on the person". Fixture: two cards the
 * person answered, which left the stack; one its author ended after their
 * line, which the stack still draws; and two they only wrote under. Failure: a
 * card that is over keeps the Attention or Decision label of its kind, or one
 * that still waits loses it.
 */

const APP = "Finish setting up Mac Studio";
const CHART = "Which chart reads best for the backlog?";
const PHOTOS = "Move the harbour photos to the archive?";
const LIMIT = "Claude's weekly limit is close";
const FIRST = "Which project goes first this week?";

const AT = Date.UTC(2026, 10, 23, 18);

const live = (title: string, author: Card["author"], ended?: Card["ended"]): Card => ({
  id: title,
  author,
  meta: author === "host" ? "Infinitary" : "firstmate",
  priority: 20,
  title,
  body: `<p>${title}</p>`,
  status: "ready",
  createdAt: AT,
  actions: ended ? [] : [{ id: "yes", label: "Go ahead", variant: "primary", default: true }],
  ...(ended ? { ended } : {}),
});

const CARDS = [
  live(LIMIT, "host"),
  live(FIRST, "firstmate"),
  live(PHOTOS, "firstmate", { by: "firstmate", at: AT, line: "The first mate ended this card." }),
];

const round = (
  n: number,
  title: string,
  presentation: "attention" | "decision",
  act: { kind: "choice"; label: string } | { kind: "reply"; you: string; answer: null },
): ConversationRound => ({
  id: `r${n}`,
  at: AT + n * 60_000,
  card: { id: title, title, presentation },
  ...act,
});

const wrote = { kind: "reply", you: "Which one is closer to done?", answer: null } as const;
const ROUNDS = [
  round(5, FIRST, "decision", wrote),
  round(4, LIMIT, "attention", wrote),
  round(3, PHOTOS, "decision", wrote),
  round(2, CHART, "decision", { kind: "choice", label: "Bars" }),
  round(1, APP, "attention", { kind: "choice", label: "Not now" }),
];

/** Each drawn row's label by its card's title, in one section of Cards or the whole view. */
const rows = (within = "") =>
  Object.fromEntries(
    [...document.querySelectorAll(`${within} [data-conversation-card]`)].map((row) => [
      row.querySelector(".conversation-tile-title")?.textContent,
      row.firstElementChild?.textContent,
    ]),
  );

test("a card that no longer waits reads Past in both views, and one that waits keeps its kind", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:cards:list", CARDS);
  bridge.answer("inf:cards:thread", (cardId) => ({ cardId, messages: [] }));
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:conversation:thread", { rounds: ROUNDS, more: false });
  await openSize();
  await openWindow(bridge);
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  await expect.poll(() => useShellStore.getState().cards.length).toBe(CARDS.length);
  useShellStore.getState().openConversation();

  const over = {
    [APP]: m.cardPastMark(),
    [CHART]: m.cardPastMark(),
    [PHOTOS]: m.cardPastMark(),
  };
  const waits = { [LIMIT]: m.uiCardKindAttention(), [FIRST]: m.uiCardKindDecision() };
  await expect.poll(() => rows()).toEqual({ ...over, ...waits });

  await userEvent.click(page.getByText(m.shellConversationCards(), { exact: true }));
  await expect.poll(() => rows('[data-conversation-section="answered"]')).toEqual(over);
  expect(rows('[data-conversation-section="waiting"]')).toEqual(waits);
});
