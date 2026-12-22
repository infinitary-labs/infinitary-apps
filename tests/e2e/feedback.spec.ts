import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { FIRSTMATE_FAILURE_TITLE } from "../../src/core/orchestrator/hostCards";
import { FEEDBACK_REQUEST_NOTE } from "../../src/core/orchestrator/wakes";
import { ANNOTATE } from "../../src/shared/cardNotes";
import { FEEDBACK_DRAFT, FEEDBACK_WORD } from "../../src/shared/feedback";
import * as m from "../../src/shared/i18n/messages.generated";
import { submitFeedbackWords } from "../../src/shared/vocabulary";
import { scratchDir } from "../helpers/scratchDirs";
import { chooseSize } from "./captureMarkers";
import { HAS_APP_MENU } from "./desktop";
import { cardBody, cardBodyElement } from "./frames";
import { type GitHubStub, STUB_LOGIN, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { bubbleWords, mateBubble } from "./lastTurn";
import { type LaunchedApp, launchApp } from "./launch";
import { minimumWindowSize, overflows, resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { promptInput } from "./prompt";
import {
  FEEDBACK_CARD_TITLE,
  FEEDBACK_FINAL_PARAGRAPH,
  FEEDBACK_ISSUE_TITLE,
  FEEDBACK_PROBLEM,
  feedbackReport,
  LONG_FEEDBACK_WORDS,
  longFeedbackReport,
} from "./scenarios/feedbackReport";
import { cardScroller, clickInBody, showCard, shownCard, shownEntry } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { focusOn, pressKey, pressWindowKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * /feedback, the way a person meets it (docs/feedback.md): Send feedback
 * from command search, or from the Help menu on a Mac, starts the message with /feedback and the message
 * box's hint names it; the first mate starts a crewmate, whose draft comes
 * back as the exact issue on a card; nothing reaches GitHub before the
 * captain's click, and the click publishes exactly the text the card showed,
 * once. GitHub is the local stand-in (`./githubStub.ts`) with the app's
 * sign-in already made; the models are the scripted stand-in.
 */

let launched: LaunchedApp | undefined;
let github: GitHubStub | undefined;

test.afterEach(async () => {
  await launched?.close();
  await github?.close();
  launched = undefined;
  github = undefined;
});

function feedbackPosts(stub: GitHubStub): string[] {
  return stub
    .requests()
    .filter((request) => /^POST \/repos\/[^/]+\/[^/]+\/issues(?:\/\d+\/comments)?$/.test(request));
}

async function lineInCard(text: Locator, scroller: Locator, words: string): Promise<boolean> {
  const box = await text.boundingBox();
  const viewport = await scroller.boundingBox();
  if (!box || !viewport) return false;
  const line = await text.evaluate((pre, phrase) => {
    const node = pre.firstChild;
    const start = node?.textContent?.indexOf(phrase) ?? -1;
    if (!node || start < 0) return null;
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + phrase.length);
    const bounds = range.getBoundingClientRect();
    const top = pre.getBoundingClientRect().top;
    return { top: bounds.top - top, bottom: bounds.bottom - top };
  }, words);
  return (
    !!line && box.y + line.top >= viewport.y && box.y + line.bottom <= viewport.y + viewport.height
  );
}

// Outside issue #859 and the approved Read the rest plan: more readable text never grants publishing approval.
test("a /feedback report shows its exact issue for review and publishes it once on the captain's click", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-feedback-");
  seedGitHubSignIn(userDataDir);
  const stub = await startGitHubStub();
  github = stub;
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [longFeedbackReport],
    userDataDir,
    env: stub.env,
  });
  const { app, page } = launched;
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  await resizeWindow(app, page, { width: 1100, height: 860 });
  const input = promptInput(page);
  await expect(input).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate(async () =>
          (await window.infinitary.forges.list()).signIns.map((signIn) => signIn.state),
        ),
      { timeout: 15_000 },
    )
    .toEqual(["ok"]);

  await test.step("Send feedback starts the message with /feedback, and the hint names it", async () => {
    await runFromSearch(app, page, "feedback.start");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(FEEDBACK_DRAFT);
    const hint = page.locator('[data-voice-input-hint="command"]');
    await expect(hint).toHaveText(m.composerHintFeedback({ command: FEEDBACK_WORD }));
    if (evidence) {
      // Command search fades out after it closes; the picture waits for the window to settle.
      await page.evaluate(() =>
        Promise.allSettled(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
            .map((animation) => animation.finished),
        ),
      );
      await page.screenshot({ path: join(evidence, "feedback-hint.png") });
    }
  });

  const issues = () => stub.openedIssues();
  await test.step("the draft comes back as the exact issue on a card, and nothing is sent", async () => {
    await input.pressSequentially(FEEDBACK_PROBLEM);
    await input.press("Enter");
    const card = shownCard(page, FEEDBACK_CARD_TITLE);
    await expect(card).toBeVisible({ timeout: 60_000 });
    const strip = cardBody(page, FEEDBACK_CARD_TITLE).locator("[data-inf-call-feedback]");
    await expect(strip.locator("[data-inf-call-title]")).toHaveText(FEEDBACK_ISSUE_TITLE);
    const opening = strip.locator("[data-inf-call-body]");
    const divider = strip.locator("[data-inf-feedback-fold]");
    const summary = divider.locator("summary");
    const rest = divider.locator("pre");
    const scroller = cardScroller(page);
    await expect(summary).toHaveAccessibleName(
      `${m.feedbackStripReadRest()}. ${m.feedbackStripDiagnostics()}`,
    );
    await expect(
      strip.getByRole("link", { name: /github\.com\/infinitary-labs\/infinitary-apps\/pulls/ }),
    ).toHaveAttribute("href", "https://github.com/infinitary-labs/infinitary-apps/pulls");
    await expect(strip).toContainText(m.feedbackStripAccount({ login: STUB_LOGIN }));
    await expect(rest).toBeHidden();
    const reviewedDestination = await strip.locator("[data-inf-call-line]").textContent();
    const first = await opening.textContent();
    const shown = `${first}${await rest.textContent()}`;
    expect(shown.startsWith(`${LONG_FEEDBACK_WORDS}\n\n`)).toBe(true);
    expect(shown).toContain("<details><summary>Diagnostics from the app</summary>");
    expect(shown).toContain("<!-- infinitary-feedback v1 kind=bug");
    expect(feedbackPosts(stub)).toEqual([]);

    await summary.scrollIntoViewIfNeeded();
    if (evidence) {
      await card.screenshot({ path: join(evidence, "feedback-divider-closed.png") });
      const heroDir = process.env.INFINITARY_FEEDBACK_HERO_DIR;
      if (heroDir) {
        await heroShot(app, page, {
          region: card,
          anchors: [page.getByRole("button", { name: submitFeedbackWords(), exact: true })],
          name: "feedback-read-the-rest",
          dir: heroDir,
          ready: () => summary.scrollIntoViewIfNeeded(),
        });
      }
    }
    const dividerTop = (await summary.boundingBox())?.y;
    await pressKey(summary, "Enter");
    await expect(summary).toBeFocused();
    await expect(rest).toBeVisible();
    await expect(summary).toHaveAccessibleName(
      `${m.feedbackStripShowLess()}. ${m.feedbackStripDiagnostics()}`,
    );
    expect((await summary.boundingBox())?.y).toBeCloseTo(dividerTop ?? -1, 0);
    expect(await opening.textContent()).toBe(first);
    for (const part of [opening, rest]) {
      expect(await part.evaluate((pre) => pre.scrollHeight - pre.clientHeight)).toBe(0);
      await expect(part).toHaveCSS("user-select", "text");
    }
    expect(feedbackPosts(stub)).toEqual([]);
    if (evidence) await regionShot(summary, join(evidence, "feedback-divider-open.png"));

    await pressKey(summary, "End");
    await expect
      .poll(() => lineInCard(rest, scroller, "<!-- infinitary-feedback v1 kind=bug"))
      .toBe(true);
    await clickInBody(summary);
    await expect(rest).toBeHidden();
    expect(feedbackPosts(stub)).toEqual([]);
    await chooseSize(app, page, 150);
    await pressKey(summary, "Space");
    await expect(rest).toBeVisible();
    await expect(summary).toBeFocused();
    const roomyWidth = await opening.evaluate((pre) => pre.clientWidth);
    const roomy = await resizeWindow(app, page, await minimumWindowSize(app));
    await expect.poll(() => opening.evaluate((pre) => pre.clientWidth)).toBeLessThan(roomyWidth);
    await expect(summary).toBeFocused();
    await expect(rest).toBeVisible();
    const reflowed = `${await opening.textContent()}${await rest.textContent()}`;
    expect(reflowed).toBe(shown);
    expect(await overflows(summary)).toBe(0);
    expect(await overflows(rest)).toBe(0);
    await resizeWindow(app, page, roomy);
    expect(feedbackPosts(stub)).toEqual([]);
    await clickInBody(summary);
    await expect(rest).toBeHidden();

    await focusOn(shownEntry(page));
    await pressWindowKey(app, "f", ["meta"]);
    const find = shownEntry(page).locator("[data-card-find-field]");
    await typeInto(find, "stale check count");
    await expect(rest).toBeHidden();
    const beforeFindResize = await opening.evaluate((pre) => pre.clientWidth);
    const wide = await resizeWindow(app, page, await minimumWindowSize(app));
    await expect
      .poll(() => opening.evaluate((pre) => pre.clientWidth))
      .toBeLessThan(beforeFindResize);
    await pressKey(find, "Enter");
    await expect(rest).toBeVisible();
    await expect
      .poll(() =>
        rest.evaluate((element) => {
          const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0];
          return range && element.contains(range.startContainer) ? range.toString() : null;
        }),
      )
      .toBe("stale check count");
    await resizeWindow(app, page, wide);
    await page.keyboard.press("Escape");
    await chooseSize(app, page, 100);
    if (await divider.evaluate((element) => (element as HTMLDetailsElement).open)) {
      await pressKey(summary, "Enter");
    }
    await expect(rest).toBeHidden();
    await focusOn(shownEntry(page));
    await pressWindowKey(app, "f", ["meta"]);
    await find.fill(m.feedbackStripDiagnostics());
    await expect
      .poll(() =>
        summary.evaluate((element) => {
          const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0];
          return range && element.contains(range.startContainer) ? range.toString() : null;
        }),
      )
      .toBe(m.feedbackStripDiagnostics());
    await expect(rest).toBeHidden();
    const beforeBreak = (await opening.textContent())?.trim().split(/\s+/).slice(-3).join(" ");
    const afterBreak = (await rest.textContent())?.trim().split(/\s+/).slice(0, 3).join(" ");
    expect(beforeBreak && afterBreak).toBeTruthy();
    await find.fill(`${beforeBreak} ${afterBreak}`);
    await expect(rest).toBeVisible();
    await expect
      .poll(() =>
        strip.evaluate((element) => {
          const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0];
          if (
            !range ||
            !element.querySelector("[data-inf-call-body]")?.contains(range.startContainer) ||
            !element.querySelector("[data-inf-feedback-fold] pre")?.contains(range.endContainer)
          )
            return null;
          return range.toString().replace(/\s+/g, " ");
        }),
      )
      .toBe(`${beforeBreak} ${afterBreak}`);
    await focusOn(cardBodyElement(page, FEEDBACK_CARD_TITLE));
    const selection = await strip.evaluate(() => {
      const range = [...(CSS.highlights.get("inf-find-current") ?? [])][0] as Range;
      const start = range.startContainer.parentElement?.closest("[data-inf-target]");
      const end = range.endContainer.parentElement?.closest("[data-inf-target]");
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return {
        words: selection?.toString().replace(/\s+/g, " "),
        sameTarget: !!start && start === end,
      };
    });
    expect(selection).toEqual({ words: `${beforeBreak} ${afterBreak}`, sameTarget: true });
    await rest.dispatchEvent("pointerup");
    await expect(
      page.getByRole("button", { name: new RegExp(`^${m.cardNoteCopy()}`) }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(`^${ANNOTATE}`) })).toBeVisible();
    await rest.evaluate(() => getSelection()?.removeAllRanges());
    await find.fill(FEEDBACK_FINAL_PARAGRAPH);
    await expect(rest).toBeVisible();
    await expect.poll(() => lineInCard(rest, scroller, FEEDBACK_FINAL_PARAGRAPH)).toBe(true);
    expect(feedbackPosts(stub)).toEqual([]);
    await page.keyboard.press("Escape");
    if (evidence) writeFileSync(join(evidence, "feedback-shown-body.txt"), shown);

    await test.step("the captain's click publishes exactly what the card showed, once", async () => {
      await pressKey(
        page.getByRole("button", { name: submitFeedbackWords(), exact: true }),
        "Enter",
      );
      await expect.poll(() => issues().length, { timeout: 20_000 }).toBe(1);
      const [opened] = issues();
      expect(opened?.path).toMatch(/^\/repos\/[^/]+\/[^/]+\/issues$/);
      expect(`POST ${opened?.path}`).toBe(reviewedDestination);
      expect(JSON.parse(opened?.body ?? "{}")).toEqual({
        title: FEEDBACK_ISSUE_TITLE,
        body: shown,
      });
      await expect(card).toHaveCount(0, { timeout: 20_000 });
      expect(issues()).toHaveLength(1);
      if (evidence)
        writeFileSync(
          join(evidence, "feedback-requests.txt"),
          `${stub.requests().join("\n")}\n\nOpened:\n${JSON.stringify(issues(), null, 2)}\n`,
        );
    });
  });
});

test("Send Feedback in the Help menu starts the message with /feedback", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(!HAS_APP_MENU, "a desktop whose window draws its own controls has no Help menu");
  launched = await launchApp({ withMockProvider: true });
  const { app, page } = launched;
  const input = promptInput(page);
  await expect(input).toBeVisible();
  // As a click on the item does: the item sits in the Help menu and runs the window command.
  await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    const item = menu?.getMenuItemById("feedback-start");
    const help = menu?.items.find((entry) => entry.role === "help");
    if (!item || !help?.submenu?.items.includes(item))
      throw new Error("No Send Feedback in the Help menu");
    item.click();
  });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(FEEDBACK_DRAFT);
  await expect(page.locator('[data-voice-input-hint="command"]')).toHaveText(
    m.composerHintFeedback({ command: FEEDBACK_WORD }),
  );
});

// Source: the captain's Approve and build on INF-11615's plan, part
// feedback-when-stuck - "Done when a journey with a failing first mate sends
// /feedback and a feedback task starts with those words", and "the crewmate
// drafts and asks as today, and nothing is published before the person's
// click"; the first journey above owns the healthy first mate that still
// receives /feedback, and the click that publishes.
test("a /feedback while the first mate's turns fail starts the feedback task from the app", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-feedback-stuck-");
  seedGitHubSignIn(userDataDir);
  const stub = await startGitHubStub();
  github = stub;
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [feedbackReport],
    userDataDir,
    env: stub.env,
  });
  const { app, page, mockProvider } = launched;
  if (!mockProvider) throw new Error("no mock provider");
  const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
  const input = promptInput(page);
  await expect(input).toBeVisible();
  mockProvider.failFirstmate(true);

  await input.fill("are you there");
  await input.press("Enter");
  await expect
    .poll(
      () =>
        page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title)),
      { timeout: 30_000 },
    )
    .toContain(FIRSTMATE_FAILURE_TITLE);

  const words = `${FEEDBACK_WORD} every message I send fails, and the answers stop after one line`;
  await input.fill(words);
  await input.press("Enter");
  const title = m.feedbackTaskTitle();
  await expect
    .poll(
      () =>
        page.evaluate(
          async (title) =>
            (await window.infinitary.tasks.board()).tasks.filter((task) => task.title === title)
              .length,
          title,
        ),
      { timeout: 30_000 },
    )
    .toBe(1);
  const started = await page.evaluate(async (title) => {
    const task = (await window.infinitary.tasks.board()).tasks.find((each) => each.title === title);
    return task ? window.infinitary.tasks.detail(task.id) : null;
  }, title);
  expect(started?.intent?.userWords).toBe(words);
  expect(started?.repo ?? null).toBeNull();
  await expect(bubbleWords(mateBubble(page))).toHaveText(`Started: ${title}`, { timeout: 20_000 });
  expect(
    mockProvider
      .requestBodies()
      .some((body) => body.includes(words) && body.includes(FEEDBACK_REQUEST_NOTE)),
  ).toBe(false);
  if (evidence) {
    await resizeWindow(app, page, { width: 1100, height: 860 });
    await page.screenshot({ path: join(evidence, "feedback-stuck-started.png") });
  }

  // The task's crewmate drafts the report and asks on its card, as from the first mate's start.
  await expect
    .poll(
      () =>
        page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title)),
      { timeout: 60_000 },
    )
    .toContain(FEEDBACK_CARD_TITLE);
  await showCard(page, FEEDBACK_CARD_TITLE);
  const strip = cardBody(page, FEEDBACK_CARD_TITLE).locator("[data-inf-call-feedback]");
  await expect(strip.locator("[data-inf-call-title]")).toHaveText(FEEDBACK_ISSUE_TITLE);
  expect(stub.openedIssues()).toEqual([]);
  if (evidence) await page.screenshot({ path: join(evidence, "feedback-stuck-review-card.png") });
  await pressKey(page.getByRole("button", { name: "Not now", exact: true }), "Enter");
  await expect(shownCard(page, FEEDBACK_CARD_TITLE)).toHaveCount(0);
  expect(feedbackPosts(stub)).toEqual([]);
});
