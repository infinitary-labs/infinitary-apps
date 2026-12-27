import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type { CardNote } from "../../src/shared/cardNotes";
import { carriedWithChoiceWords } from "../../src/shared/choiceCarried";
import { endedCloseOf, endedCornerOf, endedLineOf } from "../../src/shared/endedCard";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  LARGE_PART_BODY,
  LARGE_PART_CAPTION,
  LARGE_PART_TITLE,
  LARGE_PART_WORDS,
} from "../fixtures/cardLargePart";
import { fakeBridge } from "./bridge";
import { seededHome } from "./freshHome";
import { stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * Intent: issue 3059, "Close works even when a queued note cannot be sent, and says the note is
 * dropped": the note's own row says so before the press, and the footer counts only the notes that
 * go. The press itself is `src/renderer/src/app/cardActions.test.ts`'s.
 */
test("a queued note that cannot be sent says Close drops it, and the footer counts only the one that goes", async () => {
  const home = await seededHome({ title: LARGE_PART_TITLE, body: LARGE_PART_BODY, actions: [] });
  const listed = home["inf:cards:list"];
  if (!Array.isArray(listed) || !listed[0]) throw new Error("The seeded home read no cards");
  const ended = {
    ...listed[0],
    noteDone: endedCloseOf(),
    corner: endedCornerOf(),
    ended: { by: "firstmate" as const, at: Date.now(), ...endedLineOf("firstmate") },
  };
  await openSize();
  await openWindow(fakeBridge({ ...home, "inf:cards:list": [ended] }));
  await stageAtRest();

  const { useShellStore } = await import("../../src/renderer/src/app/store");
  const figure: CardNote = {
    start: LARGE_PART_BODY.indexOf("<figure>"),
    key: "part:71135:0123456789abcdef",
    kind: "figure",
    excerpt: LARGE_PART_CAPTION,
    comment: "Keep the front row free",
    line: 1,
  };
  // Every way to queue a note holds its quote to the 240 characters a home reads, so the test
  // queues the one past them itself.
  const unreadable: CardNote = {
    start: 0,
    key: `<p>${LARGE_PART_WORDS}</p>`,
    kind: "paragraph",
    excerpt: LARGE_PART_WORDS,
    comment: "Say which rows open last",
    line: 1,
  };
  useShellStore.setState({ replyNotes: { [ended.id]: [figure, unreadable] } });

  await expect.element(page.getByText(m.cardNoteCloseDrops(), { exact: true })).toBeVisible();
  const rows = [...document.querySelectorAll(".inf-queued-note")].map((row) => row.textContent);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain(figure.comment);
  expect(rows[0]).toContain(m.cardNoteNotSent());
  expect(rows[1]).toContain(unreadable.comment);
  expect(rows[1]).toContain(m.cardNoteCloseDrops());
  const oneGoes = carriedWithChoiceWords({ pictures: 0, files: 0, notes: 1 }) ?? "";
  await expect.element(page.getByText(oneGoes, { exact: true })).toBeVisible();
});
