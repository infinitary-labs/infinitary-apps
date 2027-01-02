import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { ANNOTATION_TITLE } from "../fixtures/cardAnnotations";
import { scratchDir } from "../helpers/scratchDirs";
import { DICTATION_KEY, holdPastTheHold, voiceSettled } from "./dictation";
import { type LaunchedApp, type LaunchOptions, launchApp } from "./launch";
import { dropFiles, PASTE_PICTURE_PNG_BASE64, pastePictures, promptInput } from "./prompt";
import { ANNOTATION_FIRSTMATE_PROMPT, cardAnnotations } from "./scenarios/cardAnnotations";
import { provideSpeech, waitForSpeechCapture } from "./speech";
import { cardReply, noteDone, shownCard } from "./stack";
import { letWordsGo } from "./voiceHelperStandIn";
import { focusOn, pressKey } from "./windowKeys";

/**
 * Intent: the outside request #1129, "let me press Enter while dictation is
 * still transcribing. The message would then send by itself as soon as
 * transcription finishes": a person holds the dictation key, talks, lets go
 * and presses Enter while the words are still coming back (docs/composer.md,
 * "Enter while the words come back"). The stand-in voice helper holds the
 * words (`voiceWordsHeldIn`) as a slow computer does, so each step sees the
 * box while it waits. Voice stays in the serial desktop lane.
 */
const TRANSCRIPT = "an ocean of stars";
const SECOND_TRANSCRIPT = "and one bright moon";
const DRAFT = "Look at";

async function launchHoldingWords(
  options: Pick<LaunchOptions, "scenarios"> = {},
): Promise<{ launched: LaunchedApp; page: Page; wordsHeldIn: string }> {
  const wordsHeldIn = scratchDir("infinitary-voice-words-");
  const launched = await launchApp({
    ...options,
    withMockProvider: true,
    voiceTranscript: TRANSCRIPT,
    voiceWordsHeldIn: wordsHeldIn,
  });
  const { page } = launched;
  await provideSpeech(page);
  await voiceSettled(page);
  await expect(promptInput(page)).toBeEnabled();
  return { launched, page, wordsHeldIn };
}

/** Holds the dictation key, talks and lets go, and returns while the words are still held. */
async function dictate(page: Page): Promise<void> {
  await page.keyboard.down(DICTATION_KEY);
  await expect(page.getByRole("button", { name: m.uiVoiceAbandon(), exact: true })).toBeVisible();
  await waitForSpeechCapture(page);
  await holdPastTheHold(page);
  await page.keyboard.up(DICTATION_KEY);
  await expect(page.locator("[data-prompt-dock]")).toHaveAttribute(
    "data-voice-transcribing",
    "true",
  );
}

/** The messages the person sent the first mate, oldest first. */
function messagesSent(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { rounds } = await window.infinitary.conversation.thread();
    return rounds.flatMap((round) => (round.kind === "message" ? [round.you] : [])).reverse();
  });
}

/** What one message to the model held, words, files and pictures alike, for each request sent so far. */
function modelMessages(launched: LaunchedApp): string[] {
  return (launched.mockProvider?.requestBodies() ?? []).flatMap((body) => {
    if (!body.trimStart().startsWith("{")) return [];
    const { messages = [] } = JSON.parse(body) as { messages?: { role: string }[] };
    return messages.flatMap((message) =>
      message.role === "user" ? [JSON.stringify(message)] : [],
    );
  });
}

const queuedHint = (page: Page) => page.locator('[data-voice-input-hint="queued"]');

test("Enter while the words come back sends the message once they are in", async () => {
  const { launched, page, wordsHeldIn } = await launchHoldingWords();
  try {
    const prompt = promptInput(page);

    await test.step("an empty box says it will send, then sends only the words", async () => {
      await dictate(page);
      await expect(prompt).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(prompt).toHaveAttribute("placeholder", /sends once transcribed/i);
      expect(await messagesSent(page)).toEqual([]);
      letWordsGo(wordsHeldIn);
      await expect.poll(() => messagesSent(page)).toEqual([TRANSCRIPT]);
      await expect(prompt).toHaveValue("");
      await expect(prompt).toBeFocused();
    });

    await test.step("a typed draft waits for the words and leaves with them", async () => {
      await prompt.fill(DRAFT);
      await dictate(page);
      await page.keyboard.press("Enter");
      await expect(queuedHint(page)).toBeVisible();
      await expect(prompt).toHaveValue(DRAFT);
      expect(await messagesSent(page)).toEqual([TRANSCRIPT]);
      letWordsGo(wordsHeldIn);
      await expect.poll(() => messagesSent(page)).toEqual([TRANSCRIPT, `${DRAFT} ${TRANSCRIPT}`]);
      await expect(prompt).toHaveValue("");
    });

    await test.step("Escape takes the send back and the words stay in the box", async () => {
      await prompt.fill(DRAFT);
      await dictate(page);
      await page.keyboard.press("Enter");
      await expect(queuedHint(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(queuedHint(page)).toHaveCount(0);
      letWordsGo(wordsHeldIn);
      const landed = `${DRAFT} ${TRANSCRIPT} `;
      await expect(prompt).toHaveValue(landed);
      await expect(prompt).toBeFocused();
      expect(await messagesSent(page)).toHaveLength(2);
      await prompt.fill("");
    });

    await test.step("Escape takes back a send that a click on Submit started", async () => {
      await dictate(page);
      await page.getByRole("button", { name: m.uiVoiceSubmit(), exact: true }).click();
      await expect(prompt).toHaveAttribute("placeholder", /sends once transcribed/i);
      await page.keyboard.press("Escape");
      await expect(prompt).not.toHaveAttribute("placeholder", /sends once transcribed/i);
      letWordsGo(wordsHeldIn);
      await expect(prompt).toHaveValue(`${TRANSCRIPT} `);
      expect(await messagesSent(page)).toHaveLength(2);
      await prompt.fill("");
    });

    await test.step("without Enter the words wait in the box", async () => {
      await dictate(page);
      letWordsGo(wordsHeldIn);
      await expect(prompt).toHaveValue(`${TRANSCRIPT} `);
      expect(await messagesSent(page)).toHaveLength(2);
      // The next Enter sends them as it always has, so the count above was not read early.
      await page.keyboard.press("Enter");
      await expect.poll(() => messagesSent(page)).toHaveLength(3);
    });

    await test.step("a recording with nothing to hear keeps the draft and says so, until Enter sends it", async () => {
      await prompt.fill(DRAFT);
      await dictate(page);
      await page.keyboard.press("Enter");
      await expect(queuedHint(page)).toBeVisible();
      letWordsGo(wordsHeldIn, "");
      const unheard = page.getByText(m.shellVoiceNothingHeard(), { exact: true });
      await expect(unheard).toBeVisible();
      await expect(queuedHint(page)).toHaveCount(0);
      await expect(prompt).toHaveValue(DRAFT);
      expect(await messagesSent(page)).toHaveLength(3);
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await messagesSent(page)).slice(3)).toEqual([DRAFT]);
      await expect(unheard).toHaveCount(0);
    });

    // The maintainer's answer on #3149: "pictures and files added while it waits still go with it".
    await test.step("a picture and a file added while it waits leave with the words", async () => {
      const notes = join(scratchDir("infinitary-voice-files-"), "sky-notes.csv");
      writeFileSync(notes, "star,brightness\nVega,0.03\n");
      const shell = page.locator("[data-voice-input-shell]");
      const picture = shell.locator("[data-voice-input-attachment]");
      const file = shell.locator("[data-voice-input-paste]");
      await prompt.fill(DRAFT);
      await dictate(page);
      await page.keyboard.press("Enter");
      await pastePictures(prompt, [{ name: "telescope.png" }]);
      await dropFiles(page, shell, [notes]);
      await expect(picture).toContainText("telescope.png");
      await expect(file).toContainText("sky-notes.csv");
      await expect(queuedHint(page)).toBeVisible();
      expect(await messagesSent(page)).toHaveLength(4);
      letWordsGo(wordsHeldIn);
      await expect.poll(async () => (await messagesSent(page)).slice(4)).toHaveLength(1);
      await expect(prompt).toHaveValue("");
      await expect(picture).toHaveCount(0);
      await expect(file).toHaveCount(0);
      await expect
        .poll(() =>
          modelMessages(launched).some(
            (message) =>
              message.includes(`${DRAFT} ${TRANSCRIPT}`) &&
              message.includes("[attached file: sky-notes.csv]") &&
              message.includes(PASTE_PICTURE_PNG_BASE64),
          ),
        )
        .toBe(true);
    });

    // The maintainer's review of #3149: the words of a recording Enter was pressed for are
    // kept when another starts; "they still land in the message box and wait there for Enter".
    await test.step("another recording keeps the first one's words, and both wait for Enter", async () => {
      await prompt.fill(DRAFT);
      await dictate(page);
      await page.keyboard.press("Enter");
      await expect(queuedHint(page)).toBeVisible();
      await dictate(page);
      await expect(queuedHint(page)).toHaveCount(0);
      letWordsGo(wordsHeldIn);
      await expect(prompt).toHaveValue(`${DRAFT} ${TRANSCRIPT} `);
      letWordsGo(wordsHeldIn, SECOND_TRANSCRIPT);
      await expect(prompt).toHaveValue(`${DRAFT} ${TRANSCRIPT} ${SECOND_TRANSCRIPT} `);
      expect(await messagesSent(page)).toHaveLength(5);
      await page.keyboard.press("Enter");
      await expect
        .poll(async () => (await messagesSent(page)).slice(5))
        .toEqual([`${DRAFT} ${TRANSCRIPT} ${SECOND_TRANSCRIPT}`]);
    });
  } finally {
    await launched.close();
  }
});

test("Enter after dictating from a card's button sends the message, not the button", async () => {
  const { launched, page, wordsHeldIn } = await launchHoldingWords({
    scenarios: [cardAnnotations([])],
  });
  try {
    const prompt = promptInput(page);
    await prompt.fill(ANNOTATION_FIRSTMATE_PROMPT);
    await pressKey(prompt, "Enter");
    await expect(shownCard(page, ANNOTATION_TITLE)).toBeVisible();
    await focusOn(noteDone(page));
    await dictate(page);
    await expect(prompt).toBeFocused();
    await page.keyboard.press("Enter");
    letWordsGo(wordsHeldIn);
    await expect.poll(() => messagesSent(page)).toEqual([ANNOTATION_FIRSTMATE_PROMPT, TRANSCRIPT]);
    await expect(shownCard(page, ANNOTATION_TITLE)).toBeVisible();
  } finally {
    await launched.close();
  }
});

// The same review: "also when the new recording is in a card's reply".
test("dictating into a card's reply keeps the words a message still waited for", async () => {
  const { launched, page, wordsHeldIn } = await launchHoldingWords({
    scenarios: [cardAnnotations([])],
  });
  try {
    const prompt = promptInput(page);
    await prompt.fill(ANNOTATION_FIRSTMATE_PROMPT);
    await pressKey(prompt, "Enter");
    await expect(shownCard(page, ANNOTATION_TITLE)).toBeVisible();
    const reply = cardReply(page);
    const replyMark = reply.row.locator("[data-dictation-mark]");

    await focusOn(prompt);
    await dictate(page);
    await page.keyboard.press("Enter");
    await expect(prompt).toHaveAttribute("placeholder", /sends once transcribed/i);
    await focusOn(reply.field);
    await page.keyboard.down(DICTATION_KEY);
    await expect(replyMark).toHaveAttribute("data-dictation-mark", "recording");
    await waitForSpeechCapture(page);
    await holdPastTheHold(page);
    await page.keyboard.up(DICTATION_KEY);
    await expect(replyMark).toHaveAttribute("data-dictation-mark", "transcribing");

    letWordsGo(wordsHeldIn);
    await expect(prompt).toHaveValue(`${TRANSCRIPT} `);
    await expect(reply.field).toBeFocused();
    await expect(reply.field).toHaveValue("");
    letWordsGo(wordsHeldIn, SECOND_TRANSCRIPT);
    await expect(reply.field).toHaveValue(`${SECOND_TRANSCRIPT} `);
    await expect(prompt).toHaveValue(`${TRANSCRIPT} `);
    expect(await messagesSent(page)).toEqual([ANNOTATION_FIRSTMATE_PROMPT]);

    await focusOn(prompt);
    await page.keyboard.press("Enter");
    await expect.poll(() => messagesSent(page)).toEqual([ANNOTATION_FIRSTMATE_PROMPT, TRANSCRIPT]);
    await expect(reply.field).toHaveValue(`${SECOND_TRANSCRIPT} `);
  } finally {
    await launched.close();
  }
});
