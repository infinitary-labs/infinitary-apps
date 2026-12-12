import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { cardBody } from "./frames";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { launchApp } from "./launch";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { pastePictures } from "./prompt";
import { readSavedData } from "./savedData";
import { cardReply, clickInBody, shownCard } from "./stack";

// INA-4: a merge card's Discard must not close the change before a fresh confirmation.
test("cancel keeps a proposed change open and confirmation closes it once", async () => {
  const userDataDir = scratchDir("merge-card-discard-");
  const taskId = "discardchange";
  const repo = seedRepo(userDataDir);
  const branch = `fm/task-${taskId}`;
  const worktreeDir = join(userDataDir, "worktree");
  execFileSync("git", ["-C", repo.repoDir, "worktree", "add", "-b", branch, worktreeDir]);
  const headSha = repo.branchHead(branch);
  const github = await startGitHubStub();
  github.servePull({ number: 55, title: "fix: correct the meter", headSha });
  github.headOf(() => repo.branchHead(branch));
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meter",
    path: repo.repoDir,
    name: "meter",
    setupKind: "clone",
    origin: "https://github.com/o/meter.git",
    runsOn: null,
    delivery: "direct-pr",
  });
  seedHostedOrigins(db, userDataDir);
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: taskId,
    title: "Correct the meter",
    status: "idle",
    repoId: "repo-meter",
    repoDir: repo.repoDir,
    worktreeDir,
    branch,
  });
  const cardId = `card-${taskId}-1`;
  seedDelivery(tasks, taskId, {
    mode: "direct-pr",
    headSha,
    prNumber: 55,
    prUrl: "https://github.com/o/meter/pull/55",
    ci: "green",
    completionOffers: [{ cardId, offerId: "offer-current", headSha, prNumber: 55, at: Date.now() }],
  });
  new CardStore(db).upsert({
    id: cardId,
    lifecycleId: "lifecycle-discard",
    offerId: "offer-current",
    taskId,
    author: "crewmate",
    priority: 30,
    title: "The meter is ready",
    meta: "crewmate",
    body: '<p>The meter is ready.</p><fieldset><legend>What should be checked?</legend><label><input type="checkbox" name="checks" value="meter"> Meter reading</label></fieldset>',
    status: "ready",
    createdAt: Date.now(),
    actions: [
      { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
      {
        id: "discard",
        label: "Discard",
        variant: "danger",
        effect: { kind: "settle", mode: "discard" },
      },
    ],
  });
  db.close();
  const app = await launchApp({ userDataDir, env: github.env });
  const closes = () =>
    github.requests().filter((request) => request === "PATCH /repos/o/meter/pulls/55");
  try {
    const card = shownCard(app.page, "The meter is ready");
    await expect(card).toBeVisible();
    await cardReply(app.page).field.fill("Keep this explanation");
    await pastePictures(cardReply(app.page).field, [{ name: "meter.png" }]);
    await expect(cardReply(app.page).pictures).toHaveCount(1);
    await clickInBody(
      cardBody(app.page, "The meter is ready").getByRole("checkbox", { name: "Meter reading" }),
    );
    await card.getByRole("button", { name: "Discard", exact: true }).click();
    let question = shownCard(app.page, "Discard this task?");
    await expect(question).toBeVisible();
    expect(closes()).toHaveLength(0);
    await expect
      .poll(() => app.page.evaluate((id) => window.infinitary.tasks.detail(id), taskId))
      .toMatchObject({ status: "active" });
    expect(existsSync(worktreeDir)).toBe(true);
    expect(
      readSavedData(userDataDir, (saved) =>
        saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get(cardId),
      ),
    ).toMatchObject({ chosen_action: null });
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(card).toBeVisible();
    await expect(cardReply(app.page).field).toHaveValue("Keep this explanation");
    await expect(cardReply(app.page).pictures).toHaveCount(1);
    await expect(
      cardBody(app.page, "The meter is ready").getByRole("checkbox", { name: "Meter reading" }),
    ).toBeChecked();
    expect(
      readSavedData(userDataDir, (saved) =>
        saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get(cardId),
      ),
    ).toMatchObject({ chosen_action: null });
    expect(existsSync(worktreeDir)).toBe(true);
    expect(closes()).toHaveLength(0);
    await card.getByRole("button", { name: "Discard", exact: true }).click();
    question = shownCard(app.page, "Discard this task?");
    await expect(question).toBeVisible();
    expect(closes()).toHaveLength(0);
    await question.getByRole("button", { name: "Discard task", exact: true }).click();
    await expect.poll(closes).toHaveLength(1);
    await expect
      .poll(() => app.page.evaluate((id) => window.infinitary.tasks.detail(id), taskId))
      .toMatchObject({ status: "dropped", closedReason: "discarded" });
  } finally {
    await app.close();
    await github.close();
  }
});
