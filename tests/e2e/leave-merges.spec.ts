import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { PROJECT_POLICY_WORDS } from "../../src/renderer/src/settings/projectsWords";
import { MERGE_WORDS } from "../../src/shared/vocabulary";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedProject } from "./projectSeed";
import { openProject } from "./projects";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  LEAVE_MERGES_CHANGE_MARKER,
  LEAVE_MERGES_CHANGE_TITLE,
  leaveMergesChange,
} from "./scenarios/leaveMergesChange";
import { shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" }).toString().trim();

/**
 * Issue 2666: Settings → Projects' Leave merges to me switch, toggled by
 * keys, stops merge cards in the project; a scripted crewmate's finished
 * change shows as a Ready for review note with its change link, and no
 * merge is sent to the GitHub stand-in.
 */
test("Leave merges to me stops merge cards and shows finished work as a ready note", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-leave-merges-");
  const bare = join(userDataDir, "github-meterlab.git");
  const meterlab = join(userDataDir, "meterlab");
  const origin = "https://github.com/octo/meterlab.git";
  git("init", "--bare", "--initial-branch=main", bare);
  git("init", "--initial-branch=main", meterlab);
  git("-C", meterlab, "config", "user.name", "Test");
  git("-C", meterlab, "config", "user.email", "test@localhost");
  git("-C", meterlab, "commit", "--allow-empty", "-m", "chore: start the meter");
  git("-C", meterlab, "remote", "add", "origin", origin);
  git("-C", meterlab, "config", `url.${bare}.insteadOf`, origin);
  git("-C", meterlab, "push", "origin", "HEAD:refs/heads/main");
  git("-C", meterlab, "fetch", "--quiet", "origin");
  git("-C", meterlab, "remote", "set-head", "origin", "--auto");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: meterlab,
    name: "meterlab",
    setupKind: "clone",
    origin,
    runsOn: null,
    delivery: "direct-pr",
    rigor: "quick",
  });
  db.close();
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.setChecks([{ name: "build", status: "completed", conclusion: "success" }]);
  github.headOf((branch) => git("-C", bare, "rev-parse", `refs/heads/${branch}`));
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [leaveMergesChange],
    userDataDir,
    env: github.env,
  });
  try {
    const { page } = launched;
    const saved = () =>
      readSavedData(userDataDir, (savedDb) => {
        const row = savedDb
          .prepare("SELECT leave_merges FROM repos WHERE id = ?")
          .get("repo-meterlab") as { leave_merges: number | null };
        return row.leave_merges;
      });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const row = await openProject(page, "repo-meterlab");
    const leave = row.getByRole("switch", { name: PROJECT_POLICY_WORDS.leaveMergesTitle });
    await expect(leave).toHaveAttribute("aria-checked", "false");
    await expect(
      row.getByRole("img", { name: PROJECT_POLICY_WORDS.leaveMerges(false, false), exact: true }),
    ).toBeVisible();
    expect(saved()).toBe(0);
    await focusOn(leave);
    await pressKey(leave, "Space");
    await expect(leave).toHaveAttribute("aria-checked", "true");
    await expect(
      row.getByRole("img", { name: PROJECT_POLICY_WORDS.leaveMerges(true, false), exact: true }),
    ).toBeVisible();
    await expect.poll(saved).toBe(1);
    await pressKey(leave, "Escape");
    await page.keyboard.press("Escape");

    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} meterlab ${LEAVE_MERGES_CHANGE_MARKER}`);
    await input.press("Enter");
    await expect(shownCard(page, LEAVE_MERGES_CHANGE_TITLE)).toBeVisible({ timeout: 60_000 });
    const body = cardBody(page, LEAVE_MERGES_CHANGE_TITLE);
    await expect(body.getByText("Ready for review")).toBeVisible();
    const change = body.getByRole("link", { name: "#100" });
    await expect(change).toHaveAttribute("href", "https://github.com/octo/meterlab/pull/100");
    expect(await body.getByRole("button", { name: MERGE_WORDS["merge-pr"] }).count()).toBe(0);
    expect(
      await page.getByRole("button", { name: MERGE_WORDS["merge-pr"], exact: true }).count(),
    ).toBe(0);
    expect(github.merges()).toEqual([]);
    const board = await page.evaluate(() => window.infinitary.tasks.board());
    const task = board.tasks.find((entry) => entry.title.includes(LEAVE_MERGES_CHANGE_MARKER));
    expect(task?.status).not.toBe("closed");

    // Turning the setting off stores 0 again for the project's next change.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Projects", exact: true }).click();
    const again = await openProject(page, "repo-meterlab");
    const off = again.getByRole("switch", { name: PROJECT_POLICY_WORDS.leaveMergesTitle });
    await expect(off).toHaveAttribute("aria-checked", "true");
    await focusOn(off);
    await pressKey(off, "Space");
    await expect(off).toHaveAttribute("aria-checked", "false");
    await expect.poll(saved).toBe(0);
  } finally {
    await launched.close();
    await github.close();
  }
});
