import { expect, test } from "@playwright/test";
import { emoteMark } from "../../src/core/orchestrator/emoteMarks";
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
import { lastTurnWords, WORDLESS_CLOSE_PROMPT_MARKER } from "./scenarios/lastTurnWords";
import { cardSurface, stageAtRest } from "./stack";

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
const plainReply = "Read the build log.\nWait for the release checks.";
const contextAsk = "Show the build checks and the example from the release guide.";
const checklistLabel = "Build checks";
const childLabel = "Test the installer";
const continuation = "Run these after the build passes.";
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
  [contextAsk]: `- ${checklistLabel}\n  ${continuation}\n  - ${childLabel}\n\n${fenceText}\n${multilineTag}\n${comment}\n\n\`\`${codeWithBackticks}\`\``,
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
    await regionShot(
      cardSurface(page),
      test.info().outputPath("conversation-literal-and-plain.png"),
    );

    await stageAtRest(page);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await askFirstmate(page, contextAsk);
    await mateBubble(page).click();
    await expect(conversationYou(page).last()).toHaveText(contextAsk);
    const parent = reply.locator(":scope > ul > li");
    await expect(parent).toHaveCount(1);
    await expect(parent).toContainText(checklistLabel);
    await expect(parent).toContainText(continuation);
    await expect(parent.getByRole("list").getByRole("listitem")).toHaveText(childLabel);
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
