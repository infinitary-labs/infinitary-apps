import { expect, test } from "@playwright/test";
import { emoteMark } from "../../src/core/orchestrator/emoteMarks";
import { FM_THREAD_CARD_TITLE } from "./crewCards";
import { THREAD_REVISE_REPLY } from "./crewScripts";
import {
  askFirstmate,
  bubbleWords,
  conversation,
  conversationReplies,
  conversationYou,
  mateBubble,
} from "./lastTurn";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import type { Scenario } from "./mockProvider";
import { regionShot } from "./pictures";
import { promptInput } from "./prompt";
import { FILE_TASK_PROMPT_MARKER, fileTask } from "./scenarios/fileTask";
import {
  FM_THREAD_CARD_REVISED_TITLE,
  FM_THREAD_PROMPT_MARKER,
  FM_THREAD_REVISE_ANSWER,
  FM_THREAD_REVISE_LABEL,
  firstmateThread,
} from "./scenarios/firstmateThread";
import { lastTurnWords, WORDLESS_CLOSE_PROMPT_MARKER } from "./scenarios/lastTurnWords";
import { cardReply, cardSurface, shownCard, stageAtRest } from "./stack";
import { runFromSearch } from "./windowKeys";

const markdownAsk = "Summarize the two release checks in a list.";
const buildLabel = "Build:";
const releaseLabel = "Release:";
const buildStatus = "tests passed";
const buildId = "build-42";
const markdownReply = `- **${buildLabel}** ${buildStatus}\n- **${releaseLabel}** see \`${buildId}\``;
const htmlAsk = "Show me the opening and closing tags for release emphasis.";
const htmlTagText = 'The tags are <em title="**Build** > Release">Release</em> and the label is ';
const htmlLabel = "Build";
const plainAsk = "What should I do before tagging?";
const plainReply = "Read the build log.\nThe calculator evaluates 2 ** 3 ** 2.";
const contextAsk = "Show the build checks and the example from the release guide.";
const checklistLabel = "Build checks";
const childLabel = "Test the installer";
const continuation = "Run these after the build passes.";
const outside = "Save the installation log for the release notes.";
const fenceText = "```md\n- **Release:** see `build-42`\n```";
const multilineTag = '<em\n title="**Build** > Release">Release</em>';
const comment = "<!--\n- **Draft:** do not publish\n-->";
const codeWithBackticks = "write ``` literally";
const receiptTitle = "Review the **Release** checklist";
const receiptAsk = `${WORDLESS_CLOSE_PROMPT_MARKER}, ${FILE_TASK_PROMPT_MARKER} ${receiptTitle}`;
const asks = {
  [markdownAsk]: markdownReply,
  [htmlAsk]: `${htmlTagText}**${htmlLabel}**.`,
  [plainAsk]: plainReply,
  [contextAsk]: `- ${checklistLabel}\n\n  ${continuation}\n\n  - ${childLabel}\n\n${outside}\n\n${fenceText}\n${multilineTag}\n${comment}\n\n\`\`${codeWithBackticks}\`\``,
};

const releaseReplies: Scenario =
  () =>
  ({ isFirstmate, wantsStream, latestUserTail, hasToolResults }) => {
    if (!isFirstmate || !wantsStream || hasToolResults) return undefined;
    const match = Object.entries(asks).find(([ask]) => latestUserTail.includes(ask));
    return match ? { text: `${match[1]}\n${emoteMark("salute")}` } : undefined;
  };

test("issue #392: only the expanded first mate reply formats bullets, bold and inline code", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [releaseReplies, lastTurnWords, fileTask],
  });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1280, height: 800 });
    await expect(promptInput(page)).toBeEnabled({ timeout: 30_000 });
    await askFirstmate(page, markdownAsk);
    const kept = (await page.evaluate(() => window.infinitary.conversation.lastTurn()))?.reply;
    expect(kept?.words).toBe(markdownReply);
    const compact = bubbleWords(mateBubble(page));
    await expect(compact).toHaveText(kept?.text ?? "");
    await expect(compact.locator("ul, strong, code")).toHaveCount(0);

    await mateBubble(page).click();
    const panel = conversation(page);
    const reply = conversationReplies(page).last();
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute("data-conversation", "everything");
    await expect(conversationYou(page).last()).toHaveText(markdownAsk);
    await expect(reply).toBeInViewport();
    await regionShot(cardSurface(page), test.info().outputPath("conversation-markdown.png"));
    await expect(reply.getByRole("list").getByRole("listitem")).toHaveText([
      `${buildLabel} ${buildStatus}`,
      `${releaseLabel} see ${buildId}`,
    ]);
    await expect(reply.locator("strong")).toHaveText([buildLabel, releaseLabel]);
    await expect(reply.locator("code")).toHaveText(buildId);

    await stageAtRest(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await askFirstmate(page, htmlAsk);
    await askFirstmate(page, plainAsk);
    await mateBubble(page).click();
    await expect(conversationYou(page).last()).toHaveText(plainAsk);
    const htmlReply = conversationReplies(page).filter({ hasText: "The tags are" });
    await expect(htmlReply).toHaveText(`${htmlTagText}${htmlLabel}.`);
    await expect(htmlReply.locator("em")).toHaveCount(0);
    await expect(htmlReply.locator("strong")).toHaveText(htmlLabel);
    await expect(reply).toBeVisible();
    expect(await reply.innerText()).toBe(plainReply);
    await expect(reply.locator("strong")).toHaveCount(0);
    await regionShot(
      cardSurface(page),
      test.info().outputPath("conversation-literal-and-plain.png"),
    );

    await stageAtRest(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await askFirstmate(page, contextAsk);
    expect(
      (await page.evaluate(() => window.infinitary.conversation.lastTurn()))?.reply?.words,
    ).toBe(asks[contextAsk]);
    await mateBubble(page).click();
    await expect(conversationYou(page).last()).toHaveText(contextAsk);
    const parent = reply.locator(":scope > ul > li");
    await expect(parent).toHaveCount(1);
    await expect(parent).toContainText(checklistLabel);
    await expect(parent).toContainText(continuation);
    await expect(parent.getByRole("list").getByRole("listitem")).toHaveText(childLabel);
    await expect(parent).not.toContainText(outside);
    await expect(reply).toContainText(outside);
    await expect(reply).toContainText(fenceText);
    await expect(reply).toContainText(multilineTag);
    await expect(reply).toContainText(comment);
    await expect(reply.locator("em, strong")).toHaveCount(0);
    await expect(reply.locator("code")).toHaveText(codeWithBackticks);

    await stageAtRest(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await askFirstmate(page, receiptAsk);
    const receipt = (await page.evaluate(() => window.infinitary.conversation.lastTurn()))?.reply;
    expect(receipt?.text).toContain(receiptTitle);
    expect(receipt?.words).toBeUndefined();
    await mateBubble(page).click();
    await expect(conversationYou(page).last()).toHaveText(receiptAsk);
    await expect(reply).toHaveText(receipt?.text ?? "");
    await expect(reply.locator("strong")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

test("issue #392: Conversation formats the answer when the first mate revises its own card", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [firstmateThread],
  });
  try {
    const { page } = launched;
    await askFirstmate(page, FM_THREAD_PROMPT_MARKER);
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    const reply = cardReply(page);
    await reply.field.fill(THREAD_REVISE_REPLY);
    await reply.send.click();
    await expect(shownCard(page, FM_THREAD_CARD_REVISED_TITLE)).toBeVisible({ timeout: 30_000 });
    await runFromSearch(launched.app, page, "firstmate.reply");
    await expect(conversation(page)).toHaveAttribute("data-conversation", "everything");
    const revised = conversationReplies(page).filter({ hasText: FM_THREAD_REVISE_LABEL });
    await expect(revised).toHaveText(FM_THREAD_REVISE_ANSWER.replaceAll("**", ""));
    await expect(revised.locator("strong")).toHaveText(FM_THREAD_REVISE_LABEL);
  } finally {
    await launched.close();
  }
});

test("issue #392: an automatic card-thread reply keeps its authored list layout", async () => {
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [releaseReplies, firstmateThread],
  });
  try {
    const { page } = launched;
    await askFirstmate(page, FM_THREAD_PROMPT_MARKER);
    await expect(shownCard(page, FM_THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    const reply = cardReply(page);
    const id = await reply.row.getAttribute("data-card-reply");
    if (!id) throw new Error("The source card has no reply row");
    await reply.field.fill(contextAsk);
    await reply.send.click();
    await expect
      .poll(
        async () =>
          (
            await page.evaluate((cardId) => window.infinitary.cards.thread(cardId), id)
          ).messages.find((message) => message.who === "firstmate")?.text,
      )
      .toBe(asks[contextAsk]);
    const compact = (await page.evaluate(() => window.infinitary.conversation.lastTurn()))?.reply;
    expect(compact?.text).toBe(asks[contextAsk].replace(/\s+/g, " "));
    await runFromSearch(launched.app, page, "firstmate.reply");
    await expect(conversation(page)).toHaveAttribute("data-conversation", "everything");
    const parent = conversationReplies(page).last().locator(":scope > ul > li");
    await expect(parent).toHaveCount(1);
    await expect(parent).toContainText(continuation);
    await expect(parent.getByRole("list").getByRole("listitem")).toHaveText(childLabel);
    await expect(parent).not.toContainText(outside);
  } finally {
    await launched.close();
  }
});
