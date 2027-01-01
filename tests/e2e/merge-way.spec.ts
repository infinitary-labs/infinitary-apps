import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { openDatabase } from "../../src/core/storage/db";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { scratchDir } from "../helpers/scratchDirs";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { launchApp } from "./launch";
import { heroShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { projectLine, projectSettings } from "./projects";
import { readSavedData } from "./savedData";
import { pressKey } from "./windowKeys";

/** A project folder of its own with no remote yet, as `seedRepo` makes one. */
function ownRepo(dir: string): void {
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" });
  git("init", "-q", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "-q", "--allow-empty", "-m", "init");
}

/**
 * The ask on issue 2891 and the maintainer's answer there: one Merge method for
 * a project in Settings → Projects, offering only the merges the project allows
 * where it lives, today's order by default, reached from the keyboard. A batched
 * project shows it only while a method is saved, since its solo merges take it.
 * The completion signal is the saved `merge_way`; the merge a click sends is
 * `tests/mergeCardWay.test.ts`'s. Requires desktop Electron and local git; no
 * real sign-in or shared project.
 */
test("a project's Merge method is picked by keys among the merges it allows", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("infinitary-merge-way-");
  const { repoDir } = seedRepo(userDataDir);
  const batchedDir = join(userDataDir, "batched");
  ownRepo(batchedDir);
  const github = await startGitHubStub();
  github.setMergeButtons({ squash: true, merge: true, rebase: false });
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  const project = {
    path: repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "direct-pr",
    rigor: "quick",
  } as const;
  seedProject(db, { ...project, id: "repo-meterlab" });
  seedProject(db, {
    ...project,
    id: "repo-batched",
    path: batchedDir,
    name: "batched",
    origin: "https://github.com/o/batched.git",
    delivery: "queue-pr",
  });
  const savedDir = join(userDataDir, "batched-saved");
  ownRepo(savedDir);
  seedProject(db, {
    ...project,
    id: "repo-batched-saved",
    path: savedDir,
    name: "batched-saved",
    origin: "https://github.com/o/batched-saved.git",
    delivery: "queue-pr",
  });
  new RepoRegistry(db, scratchDir("infinitary-merge-way-fleet-")).configure("repo-batched-saved", {
    mergeWay: "squash",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  const launched = await launchApp({ withMockProvider: true, userDataDir, env: github.env });
  try {
    const { page, app } = launched;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1100, 900);
    });
    const saved = (id: string) =>
      readSavedData(
        userDataDir,
        (savedDb) =>
          (
            savedDb.prepare("SELECT merge_way FROM repos WHERE id = ?").get(id) as {
              merge_way: string | null;
            }
          ).merge_way,
      );
    const open = async (id: string) => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Projects", exact: true }).click();
      await pressKey(projectLine(page, id).getByRole("button"), "Enter");
      return projectSettings(page, id);
    };

    const row = await open("repo-meterlab");
    const group = row.getByRole("radiogroup", { name: m.settingsProjectsMergeWay(), exact: true });
    const radio = (name: string) => group.getByRole("radio", { name, exact: true });
    await expect(radio(m.settingsProjectsMergeWayDefault())).toBeChecked();
    await expect(radio(m.settingsProjectsMergeWaySquash())).toBeVisible();
    await expect(radio(m.settingsProjectsMergeWayCommit())).toBeVisible();
    await expect(radio(m.settingsProjectsMergeWayRebase())).toHaveCount(0);
    expect(await saved("repo-meterlab")).toBeNull();

    await pressKey(radio(m.settingsProjectsMergeWayDefault()), "ArrowRight");
    await expect.poll(() => saved("repo-meterlab")).toBe("squash");
    await pressKey(radio(m.settingsProjectsMergeWaySquash()), "ArrowRight");
    await expect.poll(() => saved("repo-meterlab")).toBe("merge");

    if (test.info().repeatEachIndex === 0 && process.env.INFINITARY_TASK_EVIDENCE_DIR) {
      const policyRow = (title: string) =>
        row
          .getByText(title, { exact: true })
          .locator("xpath=ancestor::div[contains(@style,'border-top')][1]");
      await heroShot(app, page, {
        region: policyRow(m.settingsProjectsMergeWay()),
        // Whole rows at both ends, so the padded crop cuts none in half.
        anchors: [
          page.locator("[data-project-group-label]").filter({ hasText: "Changes" }),
          policyRow("Decision cards"),
        ],
        name: "project-merge-method",
        ready: async () => {
          await group.scrollIntoViewIfNeeded();
        },
      });
    }

    await pressKey(radio(m.settingsProjectsMergeWayCommit()), "ArrowLeft");
    await expect.poll(() => saved("repo-meterlab")).toBe("squash");
    await pressKey(radio(m.settingsProjectsMergeWaySquash()), "ArrowLeft");
    await expect.poll(() => saved("repo-meterlab")).toBeNull();

    // A batched project has the row only once a method is saved.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const batched = await open("repo-batched");
    await expect(batched.getByText("Require pull request checks", { exact: true })).toBeVisible();
    await expect(batched.getByText(m.settingsProjectsMergeWay(), { exact: true })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const kept = await open("repo-batched-saved");
    await expect(
      kept.getByRole("radiogroup", { name: m.settingsProjectsMergeWay(), exact: true }),
    ).toBeVisible();
  } finally {
    await launched.close();
    await github.close();
  }
});
