import type { CardNote } from "@shared/cardNotes";
import type { Card } from "@shared/cards";
import { carriedWithChoiceWords } from "@shared/choiceCarried";
import { endedCloseOf, endedCornerOf, endedLineOf } from "@shared/endedCard";
import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { LARGE_PART_TITLE, LARGE_PART_WORDS } from "../fixtures/cardLargePart";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { bodyDrawn, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: issue 3059, "Close works even when a queued note cannot be sent, and says the note is
 * dropped": the note's own row says so before the press, and the footer counts only the notes that
 * go. The press itself is `src/renderer/src/app/cardActions.test.ts`'s.
 */
const ENDED: Card = {
  id: "card-seating-plan",
  status: "ready",
  author: "firstmate",
  priority: 10,
  title: LARGE_PART_TITLE,
  meta: "first mate",
  body: `<p>${LARGE_PART_WORDS}</p>`,
  actions: [],
  createdAt: Date.now(),
  noteDone: endedCloseOf(),
  corner: endedCornerOf(),
  ended: { by: "firstmate", at: Date.now(), ...endedLineOf("firstmate") },
};
const ROWS_WORDS = "the back three rows open only once the rest of the hall is full";
const SENDS: CardNote = {
  start: 0,
  key: ENDED.body,
  kind: "paragraph",
  excerpt: ROWS_WORDS,
  span: {
    start: LARGE_PART_WORDS.indexOf(ROWS_WORDS),
    end: LARGE_PART_WORDS.indexOf(ROWS_WORDS) + ROWS_WORDS.length,
  },
  comment: "Open them from the left",
  line: 1,
};
// Every way to queue a note holds its quote to the 240 characters a home reads, so the test
// queues the one past them itself.
const UNREADABLE: CardNote = {
  start: 0,
  key: ENDED.body,
  kind: "paragraph",
  excerpt: LARGE_PART_WORDS,
  comment: "Keep the front row free",
  line: 1,
};

test("a queued note that cannot be sent says Close drops it, and the footer counts only the one that goes", async () => {
  const bridge = fakeBridge({ ...subscribed(freshHome()), "inf:cards:list": [ENDED] });
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:thread", (cardId) => ({ cardId, messages: [] }));
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(LARGE_PART_TITLE);
  await stageAtRest();

  const { useShellStore } = await import("../../src/renderer/src/app/store");
  useShellStore.setState({ replyNotes: { [ENDED.id]: [SENDS, UNREADABLE] } });

  await expect.element(page.getByText(m.cardNoteCloseDrops(), { exact: true })).toBeVisible();
  const rows = [...document.querySelectorAll(".inf-queued-note")].map((row) => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain(SENDS.comment);
  expect(rows[0]).toContain(m.cardNoteNotSent());
  expect(rows[1]).toContain(UNREADABLE.comment);
  expect(rows[1]).toContain(m.cardNoteCloseDrops());
  const oneGoes = carriedWithChoiceWords({ pictures: 0, files: 0, notes: 1 }) ?? "";
  await expect.element(page.getByText(oneGoes, { exact: true })).toBeVisible();
});
