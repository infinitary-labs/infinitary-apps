import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import type { Card } from "../../src/shared/cards";
import { LIVE_VALIDATION_RESULT_WORDS } from "../../src/shared/liveValidationSummary";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { type GitHubStub, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  reaskedValidationOffer,
  STALE_EFFECT_ACCEPT,
  STALE_EFFECT_MARKER,
  STALE_EFFECT_TITLE,
  STALE_REASK_ACCEPT,
  STALE_REASK_MARKER,
  STALE_REASK_TITLE,
  STALE_REASK_TITLE_2,
  staleEffectClick,
} from "./scenarios/staleValidationOffer";
import { expectNoCard, shownCard } from "./stack";

/**
 * "One decision is one card offer" (docs/delivery-rigor.md) on the desktop,
 * two isolated routes on a live card:
 *
 * 1. A pending effect the assigned reviewer cleared at one version answers
 *    nothing once the host's recorded head moves with the offer on show
 *    unrevised: the footer click is refused, the card retires to a
 *    buttonless note, and the ask records no approval.
 * 2. Accept on the obsolete offer brings the saved re-ask to the stage without
 *    recording an answer. Retrying Accept with the obsolete offer is refused;
 *    only the replacement's own Accept approves and closes the card.
 *    Decline and Got it on distinct obsolete questions are covered in
 *    `src/core/orchestrator/validationQuestion.staleClick.test.ts`.
 *
 * Real: the repository and the task's working copy, the validation record
 * and its one writer, the assigned review and its clearance, the card's
 * chrome click and the host's click door. Stand-ins: the models
 * (`./scenarios/staleValidationOffer.ts`) and GitHub (`./githubStub.ts`),
 * which the record never reaches.
 */

const REPO_NAME = "meterlab";

/** The marker's task, commissioned through the first mate. */
async function journey(launched: LaunchedApp, marker: string) {
  const { page } = launched;
  await resizeWindow(launched.app, page, { width: 1280, height: 900 });
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${REPO_NAME} ${marker}`);
  await input.press("Enter");
  const taskOf = () =>
    page
      .evaluate(() => window.infinitary.tasks.board())
      .then((board) => board.tasks.find((item: TaskView) => item.title.includes(marker)));
  await expect.poll(async () => (await taskOf())?.id, { timeout: 60_000 }).toBeTruthy();
  return { page, taskId: String((await taskOf())?.id) };
}

function seedJourneyApp(userDataDir: string) {
  const repo = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repo.repoDir,
    name: REPO_NAME,
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "direct-pr",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  seedGitHubSignIn(userDataDir);
}

const rowsOf = (page: LaunchedApp["page"], taskId: string) =>
  page.evaluate(async (id) => {
    const detail = await window.infinitary.tasks.detail(id);
    return detail.liveValidation?.rows.map((row) => [row.id, row.result]);
  }, taskId);

/** What the task's own record says about its validation, read while the app runs. */
function recordFacts(userDataDir: string, taskId: string) {
  return readSavedData(userDataDir, (db) => {
    const delivery = new TaskStore(db).get(taskId)?.delivery;
    const asked = delivery?.liveValidation?.permissions.find(
      (item) => item.request.kind === "effect" || item.request.id === "live-turn-check",
    );
    return {
      head: delivery?.validationHead,
      askedHead: asked?.request.kind === "effect" ? asked.request.head : undefined,
      cleared: (delivery?.liveValidation?.reviews ?? []).some((review) =>
        review.effects.includes("post-release-comment"),
      ),
      requestId: asked?.request.id,
      state: asked?.state,
      boundOffer: asked?.decision?.offer,
      answer: asked?.answer,
    };
  });
}

/** The card row as the durable store keeps it, which may run ahead of the stage. */
function savedRow(userDataDir: string, cardId: string) {
  return readSavedData(userDataDir, (db) => {
    const card = new CardStore(db).get(cardId);
    return card ? { offerId: card.offerId, title: card.title } : undefined;
  });
}

const cardRow = (page: LaunchedApp["page"], id: string) =>
  page
    .evaluate(() => window.infinitary.cards.list())
    .then((cards: Card[]) => cards.find((card: Card) => card.id === id));

/** One press through the host's own door, as the card's chrome stamps it. */
function pressChrome(
  page: LaunchedApp["page"],
  card: Pick<Card, "id"> & { lifecycleId?: string },
  actionId: string,
  gesture: { id: string; offerId: string; lifecycleId?: string },
) {
  return page
    .evaluate(
      async (a) => {
        try {
          const answer = await window.infinitary.cards.act(
            a.cardId,
            a.actionId,
            "chrome",
            undefined,
            a.gesture,
          );
          return (answer as { refusal?: string }).refusal ?? "answered without refusal";
        } catch (error) {
          return String(error);
        }
      },
      { cardId: card.id, actionId, gesture },
    )
    .then((refusal) => refusal);
}

async function cardIdByTitle(page: LaunchedApp["page"], title: string) {
  const card = await page
    .evaluate(() => window.infinitary.cards.list())
    .then((cards: Card[]) => cards.find((entry: Card) => entry.title === title));
  return String(card?.id);
}

test.describe("a card ask whose version moved answers nothing", () => {
  let launched: LaunchedApp;
  let github: GitHubStub;
  let userDataDir: string;

  test.beforeAll(async () => {
    userDataDir = scratchDir("infinitary-stale-effect-");
    seedJourneyApp(userDataDir);
    github = await startGitHubStub();
    launched = await launchApp({
      withMockProvider: true,
      scenarios: [staleEffectClick],
      userDataDir,
      env: github.env,
      keys: "vim",
    });
  });

  test.afterAll(async () => {
    await launched?.close();
    await github?.close();
  });

  test("the footer click on the still-displayed effect records no approval once the head moved", async () => {
    const { page, taskId } = await journey(launched, STALE_EFFECT_MARKER);
    // The card goes up on the turn the cleared review hands back, so its
    // binding stands: the run waits on the review, never on an uncleared ask.
    await expect(shownCard(page, STALE_EFFECT_TITLE)).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => rowsOf(page, taskId))
      .toEqual([["release-comment", LIVE_VALIDATION_RESULT_WORDS.notRun]]);
    const cardId = await cardIdByTitle(page, STALE_EFFECT_TITLE);
    const shown = await cardRow(page, cardId);
    if (!shown?.offerId) throw new Error("the asked card shows no offer");
    // The review the first mate commissioned cleared the effect at the asked
    // version, and the builder's next record moved the host's recorded head
    // under the ask - the offer on show is never revised.
    await expect
      .poll(() => {
        const facts = recordFacts(userDataDir, taskId);
        return facts.cleared && facts.head && facts.askedHead && facts.head !== facts.askedHead;
      })
      .toBe(true);
    expect((await cardRow(page, cardId))?.offerId).toBe(shown.offerId);
    const before = recordFacts(userDataDir, taskId);
    expect(before).toMatchObject({
      requestId: "post-release-comment",
      state: "requested",
      boundOffer: shown.offerId,
    });
    // The captain accepts the effect as it stands on screen: the version it
    // was asked at is gone, so the door refuses and records nothing.
    await page.getByRole("button", { name: STALE_EFFECT_ACCEPT.label, exact: true }).click();
    await expect(shownCard(page, "This validation question needs a new answer")).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByRole("button", { name: STALE_EFFECT_ACCEPT.label })).toHaveCount(0);
    await expect
      .poll(() => rowsOf(page, taskId))
      .toEqual([["release-comment", LIVE_VALIDATION_RESULT_WORDS.notRun]]);
    expect(await cardRow(page, cardId)).toMatchObject({
      title: "This validation question needs a new answer",
      actions: [],
    });
    const after = recordFacts(userDataDir, taskId);
    expect(after).toMatchObject({
      requestId: before.requestId,
      state: "expired",
      boundOffer: shown.offerId,
    });
    expect(after.answer).toBeUndefined();
    // The refusal names its guard exactly: the asked version moved. A
    // generic stale result could not tell the head guard from a clearance
    // loss, which re-recording the plan also causes.
    const reason = await page.evaluate(async (id) => {
      const detail = await window.infinitary.tasks.detail(id);
      const read = (entries: { text?: string | null }[]) =>
        entries
          .filter((entry) => String(entry.text ?? "").includes("ask again"))
          .map((entry) => entry.text);
      return [...read(detail.timeline ?? []), ...read(detail.events ?? [])];
    }, taskId);
    expect(reason).toContain("The validation request's version changed; ask again.");
  });
});

test.describe("a replaced card offer answers nothing", () => {
  let launched: LaunchedApp;
  let github: GitHubStub;
  let userDataDir: string;

  test.beforeAll(async () => {
    userDataDir = scratchDir("infinitary-reask-offer-");
    seedJourneyApp(userDataDir);
    github = await startGitHubStub();
    launched = await launchApp({
      withMockProvider: true,
      scenarios: [reaskedValidationOffer],
      userDataDir,
      env: github.env,
      keys: "vim",
    });
  });

  test.afterAll(async () => {
    await launched?.close();
    await github?.close();
  });

  test("Accept on the replaced offer answers nothing, and only the re-ask's own offer approves", async () => {
    const { page, taskId } = await journey(launched, STALE_REASK_MARKER);
    // The report closes the first card out to the stage; the re-ask under
    // the same id holds the crewmate's next model response open, the way
    // `staleOffer.ts` does, so the revision waits saved behind while the
    // first offer is still what the captain sees. The held response is the
    // deterministic window - no sleep.
    await expect(shownCard(page, STALE_REASK_TITLE)).toBeVisible({ timeout: 60_000 });
    const firstShown = await cardRow(page, await cardIdByTitle(page, STALE_REASK_TITLE));
    const cardId = firstShown?.id ?? "";
    const staleOffer = firstShown?.offerId;
    if (!staleOffer) throw new Error("the asked card shows no offer");
    await expect.poll(() => launched.mockProvider?.heldRequests(), { timeout: 60_000 }).toBe(1);
    // The durable saved row ran ahead of the stage: the revision is written
    // under the same id while the first offer is still displayed. The stage
    // snapshot alone cannot see this, so the row is read from the store.
    await expect
      .poll(async () => (await savedRow(userDataDir, cardId))?.title, { timeout: 60_000 })
      .toBe(STALE_REASK_TITLE_2);
    const savedCard = await savedRow(userDataDir, cardId);
    const saved = savedCard?.offerId;
    if (!saved) throw new Error("the saved row carries no offer");
    expect(savedCard?.title).toBeTruthy();
    expect(saved).not.toBe(staleOffer);
    await expect(shownCard(page, STALE_REASK_TITLE)).toBeVisible();
    await expectNoCard(page, STALE_REASK_TITLE_2);
    // The captain accepts while the re-ask waits behind: the click names
    // the offer on show, whose binding has moved to the saved revision, so
    // it records nothing and brings the saved question to the stage.
    await page.getByRole("button", { name: STALE_REASK_ACCEPT.label, exact: true }).click();
    await expect(shownCard(page, STALE_REASK_TITLE_2)).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => rowsOf(page, taskId))
      .toEqual([["live-turn", LIVE_VALIDATION_RESULT_WORDS.notRun]]);
    const staged = recordFacts(userDataDir, taskId);
    expect(staged.state).toBe("requested");
    expect(staged.boundOffer).toBe(saved);
    // Against the standing re-ask, the replaced offer answers nothing too:
    // the chrome click naming it is refused by name, the binding and the
    // card untouched - the door's own action-changed refusal words.
    const standing = await cardRow(page, cardId);
    if (!standing) throw new Error("the standing re-ask left the stage");
    const refusal = await pressChrome(page, standing, STALE_REASK_ACCEPT.id, {
      id: "replaced-offer-gesture",
      offerId: staleOffer,
      lifecycleId: standing.lifecycleId,
    });
    expect(refusal).toBe(
      "This action changed or still waits for other work. Read its current card before confirming.",
    );
    await expect
      .poll(() => rowsOf(page, taskId))
      .toEqual([["live-turn", LIVE_VALIDATION_RESULT_WORDS.notRun]]);
    expect(recordFacts(userDataDir, taskId).boundOffer).toBe(saved);
    // The re-ask's own click approves: the captain's answer is the
    // replacement's, recorded on the offer it was made on, and the card
    // closes like any other answer.
    await page.getByRole("button", { name: STALE_REASK_ACCEPT.label, exact: true }).click();
    await expectNoCard(page, STALE_REASK_TITLE_2);
    // The answer the record keeps is the replacement's: approved on the
    // re-ask's own offer, under the acceptance's own words. The scenario's
    // row label says nothing here - the check never ran - so this is the
    // fact that answers the route.
    const final = recordFacts(userDataDir, taskId);
    expect(final.state).toBe("approved");
    expect(final.boundOffer).toBe(saved);
    expect(final.answer?.label).toBe(STALE_REASK_ACCEPT.label);
  });
});
