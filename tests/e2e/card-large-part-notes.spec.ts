import { expect, test } from "@playwright/test";
import {
  type CardNote,
  NOTE_COMMENT_LABEL,
  POINT_AT,
  queuedNotesWords,
  sendNotesLabel,
} from "../../src/shared/cardNotes";
import { LARGE_PART_CAPTION, LARGE_PART_TITLE } from "../fixtures/cardLargePart";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import { LARGE_PART_END, LARGE_PART_PROMPT, largePartNotes } from "./scenarios/largePartNotes";
import {
  expectCardSeen,
  expectEndedCard,
  expectNoCard,
  noteDone,
  shownCard,
  shownEntry,
  stageAtRest,
} from "./stack";
import { pressKey } from "./windowKeys";

/**
 * Intent: issue 3059 ("A note on a very large card part cannot be sent, and it blocks Close"): a
 * note can be sent on any part Point at can pick, and one still queued never holds up Close on a
 * card its author withdrew. The card holds a figure whose markup passes a note key's 65,536
 * characters. One disposable app per case, a scripted first mate, no sign-in.
 */
const NOTE = "Keep the front row free";
type App = Awaited<ReturnType<typeof launchApp>>;

async function showSeatingPlan({ page }: App): Promise<void> {
  const prompt = promptInput(page);
  await prompt.fill(LARGE_PART_PROMPT);
  await pressKey(prompt, "Enter");
  await expect(shownCard(page, LARGE_PART_TITLE)).toBeVisible();
  await expect(cardBody(page, LARGE_PART_TITLE).getByText(LARGE_PART_CAPTION)).toBeVisible();
}

async function queueNoteOnFigure({ page }: App): Promise<void> {
  await page.getByRole("button", { name: new RegExp(`^${POINT_AT}`) }).click();
  await cardBody(page, LARGE_PART_TITLE).locator("figure").dispatchEvent("click");
  const comment = page.getByRole("textbox", { name: NOTE_COMMENT_LABEL });
  await comment.fill(NOTE);
  await pressKey(comment, "Enter");
  await expect(page.getByText(queuedNotesWords(1), { exact: true })).toBeVisible();
}

async function withdrawSeatingPlan({ page }: App): Promise<void> {
  await expectCardSeen(page, LARGE_PART_TITLE);
  const prompt = promptInput(page);
  await prompt.fill(LARGE_PART_END);
  await pressKey(prompt, "Enter");
  await expectEndedCard(page, LARGE_PART_TITLE);
}

/** The comments of the notes the card's thread kept, as its author reads them. */
function keptComments(userDataDir: string): string[] {
  const rows = readSavedData(
    userDataDir,
    (db) =>
      db
        .prepare(
          "SELECT m.notes_json FROM card_messages m JOIN cards c ON c.id=m.card_id WHERE c.title=? AND m.who='captain' AND m.notes_json IS NOT NULL ORDER BY m.id",
        )
        .all(LARGE_PART_TITLE) as { notes_json: string }[],
  );
  return rows.flatMap((row) =>
    (JSON.parse(row.notes_json) as CardNote[]).map((note) => note.comment),
  );
}

test("a note on a figure longer than a note's key reaches the card's author", async () => {
  const readings: string[] = [];
  const a = await launchApp({ withMockProvider: true, scenarios: [largePartNotes(readings)] });
  try {
    await showSeatingPlan(a);
    await queueNoteOnFigure(a);
    await a.page.getByRole("button", { name: new RegExp(`^${sendNotesLabel(1)}`) }).click();
    await expect(a.page.getByText(queuedNotesWords(1), { exact: true })).toHaveCount(0);
    await expect(shownEntry(a.page).getByRole("alert")).toHaveCount(0);
    await expect.poll(() => readings.length).toBe(1);
    expect(readings[0]).toContain(NOTE);
    expect(readings[0]).toContain(LARGE_PART_CAPTION);
    await stageAtRest(a.page);
    await a.page.screenshot({ path: test.info().outputPath("sent.png") });
  } finally {
    await a.close();
  }
});

test("Close on a withdrawn card takes the note on its large figure along", async () => {
  const a = await launchApp({ withMockProvider: true, scenarios: [largePartNotes([])] });
  try {
    await showSeatingPlan(a);
    await queueNoteOnFigure(a);
    await withdrawSeatingPlan(a);
    await expect(a.page.getByText(queuedNotesWords(1), { exact: true })).toBeVisible();
    await noteDone(a.page).click();
    await expectNoCard(a.page, LARGE_PART_TITLE);
    expect(keptComments(a.userDataDir)).toEqual([NOTE]);
    await stageAtRest(a.page);
    await a.page.screenshot({ path: test.info().outputPath("closed.png") });
  } finally {
    await a.close();
  }
});
