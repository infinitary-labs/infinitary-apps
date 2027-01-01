import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { englishOf, said } from "../../src/shared/i18n/said";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { PROJECT_CHANGE_MANY_MARKER, projectChangeMany } from "./scenarios/projectChangeMany";
import { expectNoCard, shownCard } from "./stack";
import { runFromSearch, untilFocused } from "./windowKeys";

/**
 * GitHub issue 3290: one setting asked for in several projects raises one
 * card, answered from the keyboard. A project that changed after the card
 * went up is left alone and named on a note, and the others still change.
 * The completion signal is each saved project's Ask before merging. Requires
 * desktop Electron and local git; no real sign-in or shared resource.
 */

const PROJECTS = ["website", "billing", "handbook"];
const IDS = PROJECTS.map((name) => `repo-${name}`);
const TITLE = "Change website and 2 more?";

test("one card changes one setting in every project, and names the one that changed meanwhile", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-project-change-many-");
  const db = openDatabase(userDataDir);
  PROJECTS.forEach((name, index) => {
    const dir = join(userDataDir, name);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", dir], { stdio: "pipe" });
    seedProject(db, {
      id: `repo-${name}`,
      path: dir,
      name,
      setupKind: "init",
      origin: null,
      runsOn: null,
      addedAt: index + 1,
    });
  });
  db.close();
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [projectChangeMany(IDS)],
    userDataDir,
  });
  try {
    const { app, page } = launched;
    const merges = () =>
      page.evaluate(async (ids) => {
        const repos = await window.infinitary.repos.list();
        return ids.map((id) => repos.find((repo) => repo.id === id)?.autonomy);
      }, IDS);
    const askAndApply = async (title: string, beforeApply?: () => Promise<void>) => {
      const input = promptInput(page);
      await input.fill(PROJECT_CHANGE_MANY_MARKER);
      await input.press("Enter");
      const card = shownCard(page, title);
      await expect(card).toBeVisible({ timeout: 45_000 });
      const body = cardBody(page, title).locator("body");
      for (const name of PROJECTS)
        await expect(body.getByRole("row", { name: new RegExp(`^${name} `) })).toBeVisible();
      await beforeApply?.();
      const apply = card.getByRole("button", { name: "Apply change", exact: true });
      await runFromSearch(app, page, "focus.card-actions");
      await untilFocused(apply);
      await page.keyboard.press("Enter");
      await expectNoCard(page, title);
    };

    await test.step("A project changed after the card went up is skipped and named", async () => {
      await askAndApply(TITLE, async () => {
        await page.evaluate(
          (id) => window.infinitary.repos.configure(id, { rigor: "reviewed" }),
          "repo-handbook",
        );
      });
      await expect.poll(merges, { timeout: 15_000 }).toEqual([true, true, false]);
      const note = englishOf(said("projectsChangeSkippedTitle", { count: 1 }));
      await expect(shownCard(page, note)).toBeVisible({ timeout: 15_000 });
      await expect(
        cardBody(page, note).getByRole("row", {
          name: `handbook ${englishOf(said("projectsChangeStale"))}`,
        }),
      ).toBeVisible();
      await shownCard(page, note).getByRole("button", { name: "Got it" }).click();
      await expectNoCard(page, note);
    });

    await test.step("Asked again, one Apply change leaves every project changed", async () => {
      const title = "Change handbook?";
      await askAndApply(title, async () => {
        for (const name of ["website", "billing"])
          await expect(
            cardBody(page, title).getByRole("row", {
              name: `${name} ${englishOf(said("projectsChangeAlready"))}`,
            }),
          ).toBeVisible();
      });
      await expect.poll(merges, { timeout: 15_000 }).toEqual([true, true, true]);
    });
  } finally {
    await launched.close();
  }
});
