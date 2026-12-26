import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { type GitHubStub, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import {
  CHECK_ANSWERS_LEAD,
  CHECK_APPROVE,
  CHECK_LIST_MARKER,
  CHECK_LIST_TITLE,
  CLAUDE_CHECK,
  CODEX_CHECK,
  checkListCard,
  LISTED_CHECKS,
  METER_CHECK,
  ONE_CHECK_MARKER,
  ONE_CHECK_TITLE,
  TARIFF_CHECK,
} from "./scenarios/checkListCard";
import { expectNoCard, showCard, shownCard, shownEntry } from "./stack";
import { focusOn, pressKey, pressWindowKey, untilFocused } from "./windowKeys";

/**
 * INF-18616 (#1331), the captain's picks on INF-18543: one card lists every
 * check a crewmate asks about, a row each, arriving ticked; the click
 * approves exactly the ticked rows and keeps one yes listing them, which
 * covers no other check. The card names a planned check it leaves out. One
 * check asked alone keeps the panel it had, with no row to tick.
 *
 * Real: the repository and working copy, the validation record and its
 * writer, the drawn list, the card frame's answers and the captain's keys.
 * Stand-ins: the models (`checkListCard`) and GitHub (`./githubStub.ts`),
 * which the record never reaches.
 */

const REPO_NAME = "meterlab";
let launched: LaunchedApp;
let github: GitHubStub;

test.beforeAll(async () => {
  const userDataDir = scratchDir("infinitary-check-list-");
  const repo = seedRepo(userDataDir);
  github = await startGitHubStub();
  seedGitHubSignIn(userDataDir);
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
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [checkListCard],
    userDataDir,
    env: github.env,
    keys: "vim",
  });
  await resizeWindow(launched.app, launched.page, { width: 1280, height: 900 });
});

test.afterAll(async () => {
  await launched.close();
  await github.close();
});

async function askedOn(page: Page, marker: string, title: string) {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${REPO_NAME} ${marker}`);
  await input.press("Enter");
  await expect(shownCard(page, title)).toBeVisible({ timeout: 60_000 });
  await showCard(page, title);
  return cardBody(page, title);
}

/** The task's timeline row holding what the crewmate reported the app answered. */
const answers = (page: Page, marker: string) =>
  page.evaluate(
    async ([mark, lead]) => {
      const { tasks } = await window.infinitary.tasks.board();
      const task = tasks.find((item: TaskView) => item.title.includes(mark as string));
      const detail = task ? await window.infinitary.tasks.detail(task.id) : undefined;
      return detail?.events.find((event) => event.text.includes(lead as string))?.text ?? "";
    },
    [marker, CHECK_ANSWERS_LEAD],
  );

test("the keys untick one check of three, and the yes covers the other two alone", async () => {
  const { page, app } = launched;
  const frame = await askedOn(page, CHECK_LIST_MARKER, CHECK_LIST_TITLE);
  const row = (check: { action: string }) => frame.getByLabel(check.action);
  const approve = page.getByRole("button", { name: CHECK_APPROVE.label, exact: true });

  await expect(frame.getByRole("checkbox")).toHaveCount(LISTED_CHECKS.length);
  for (const check of LISTED_CHECKS) {
    await expect(row(check)).toBeChecked();
    const drawn = frame.getByRole("listitem").filter({ has: row(check) });
    await expect(drawn).toContainText(check.resources);
    await expect(drawn).toContainText(check.cost);
  }
  const leftOut = frame.locator("[data-inf-checks-left-out]");
  await expect(leftOut).toContainText(METER_CHECK.action);
  await expect(leftOut).not.toContainText(TARIFF_CHECK.action);

  await focusOn(shownEntry(page));
  await pressWindowKey(app, "}", ["shift"]);
  await untilFocused(row(CLAUDE_CHECK));
  await row(CLAUDE_CHECK).press("Tab");
  await untilFocused(row(CODEX_CHECK));
  await row(CODEX_CHECK).press("Tab");
  await untilFocused(row(TARIFF_CHECK));

  // With no row ticked there is nothing to approve, so the card holds its button.
  for (const check of LISTED_CHECKS) await pressKey(row(check), "Space");
  for (const check of LISTED_CHECKS) await expect(row(check)).not.toBeChecked();
  await expect(approve).toHaveAttribute("aria-disabled", "true");

  await pressKey(row(CLAUDE_CHECK), "Space");
  await pressKey(row(TARIFF_CHECK), "Space");
  await expect(approve).not.toHaveAttribute("aria-disabled", "true");
  await expect(row(CODEX_CHECK)).not.toBeChecked();
  await focusOn(approve);
  await approve.press("Enter");
  await expectNoCard(page, CHECK_LIST_TITLE);

  // The crewmate named that yes for the check left out and the one unticked.
  const listed = [CLAUDE_CHECK, TARIFF_CHECK]
    .map(({ id, resources, cost }) => `${id} (uses "${resources}", one run costs "${cost}")`)
    .join("; ");
  for (const refused of [METER_CHECK, CODEX_CHECK])
    await expect
      .poll(() => answers(page, CHECK_LIST_MARKER), { timeout: 30_000 })
      .toContain(
        `lists these checks and covers no other: ${listed}. It does not list ${refused.id} as planned now`,
      );
});

test("one check asked alone keeps its panel, with no row to tick", async () => {
  const { page } = launched;
  const frame = await askedOn(page, ONE_CHECK_MARKER, ONE_CHECK_TITLE);
  await expect(frame.getByRole("heading", { name: "Check approval" })).toBeVisible();
  for (const words of [CLAUDE_CHECK.action, CLAUDE_CHECK.resources, CLAUDE_CHECK.cost])
    await expect(frame.getByText(words, { exact: true })).toBeVisible();
  await expect(frame.getByRole("checkbox")).toHaveCount(0);
  await expect(frame.locator("[data-inf-checks-left-out]")).toHaveCount(0);
  const approve = page.getByRole("button", { name: CHECK_APPROVE.label, exact: true });
  await focusOn(approve);
  await approve.press("Enter");
  await expectNoCard(page, ONE_CHECK_TITLE);
});
