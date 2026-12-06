import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { stallCardId } from "../../src/core/orchestrator/idleStallCardNames";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import type { MergeReview } from "../../src/shared/mergeReview";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { pressPointer } from "./layout";
import { shownCard, stageAtRest } from "./stack";
import { runFromSearch } from "./windowKeys";

const TASK = "settings-review";
const PULL = {
  prNumber: 373,
  prUrl: "https://github.com/infinitary-labs/infinitary-apps/pull/373",
};
const WAIT = `review PR #${PULL.prNumber}`;
const REPORT = "PR #361 covers a separate fix; this change needs an approving review.";
const SELECTED = {
  id: "review-fork-story",
  kind: "github",
  host: "github.com",
  owner: "infinitary-labs",
  name: "infinitary-apps",
  number: 361,
  headSha: "1872f1f012005e5dffe48923437cc9f2f52c8152",
  base: "main",
  branch: "inf/story-preparation-refuses-fork-contributions-to-7e38",
  method: "squash",
  title: "fix(forge): heal pre-confirmation captures with the confirmed contribution route",
  at: Date.now(),
} satisfies MergeReview;

const cases = [
  { state: "a saved page", delivery: PULL, reference: PULL.prNumber, opens: PULL.prUrl },
  { state: "no saved page", delivery: { prNumber: PULL.prNumber }, reference: PULL.prNumber },
  {
    state: "an unusable saved page",
    delivery: { ...PULL, prUrl: PULL.prUrl.replace("https:", "http:") },
    reference: PULL.prNumber,
  },
  {
    state: "a newly selected request without its own saved page",
    delivery: { ...PULL, checkTarget: SELECTED },
    reference: SELECTED.number,
  },
  { state: "a report without a saved change", delivery: {} },
];

// Issue #407: the actual overdue review alert opens the stored page, by
// click and by keyboard, and never derives one from its wait or report.
for (const { state, delivery, reference, opens } of cases) {
  test(`a stuck-task alert handles ${state}`, async () => {
    const userDataDir = scratchDir("infinitary-stall-card-pull-");
    const db = openDatabase(userDataDir);
    try {
      const tasks = new TaskService({ db });
      const worktreeDir = join(userDataDir, "worktrees", TASK);
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, {
        id: TASK,
        title: "Save a settings choice during sign-in",
        status: "completed",
        worktreeDir,
      });
      seedDelivery(tasks, TASK, { mode: "direct-pr", ...delivery });
      tasks.turns.recordReport(TASK, { text: REPORT, declared: { wait: { reason: WAIT } } });
      tasks.placement.setGate(TASK, { kind: "captain", reason: WAIT });
      const now = Date.now();
      tasks.turns.recordRecovery(TASK, {
        rung: 2,
        count: 2,
        at: now - 35 * 60_000,
        idleSince: now - 90 * 60_000,
      });
    } finally {
      db.close();
    }

    const { app, page, close } = await launchApp({ userDataDir, gpuBenchmarking: true });
    try {
      const raised = () =>
        page.evaluate(async (id) => {
          const card = (await window.infinitary.cards.list()).find((entry) => entry.id === id);
          return card?.author === "host" ? card.title : undefined;
        }, stallCardId(TASK));
      await expect.poll(raised).toBeDefined();
      const title = await raised();
      if (!title) throw new Error("The overdue task did not raise its alert");
      const card = shownCard(page, title);
      const body = cardBody(page, title);
      const links = body.getByRole("link");
      await expect(body.locator("body")).toContainText(REPORT);
      if (reference !== undefined) {
        await expect(
          body.getByText(`${m.recordDeliveryPullRequest()} #${reference}`, { exact: true }),
        ).toBeVisible();
      }
      if (opens === undefined) {
        await expect(links).toHaveCount(0);
        return;
      }
      await expect(links).toHaveCount(1);
      await expect(links).toHaveAttribute("href", opens);
      await app.evaluate(({ shell }) => {
        const urls: string[] = [];
        Object.assign(globalThis, { openedStallRequestUrls: urls });
        shell.openExternal = async (url) => {
          urls.push(url);
        };
      });
      const opened = () =>
        app.evaluate(
          () => (globalThis as { openedStallRequestUrls?: string[] }).openedStallRequestUrls ?? [],
        );
      await stageAtRest(page);
      await pressPointer(page, links);
      await expect.poll(opened).toEqual([opens]);

      await runFromSearch(app, page, "focus.card-body");
      await expect(card.locator("[data-card-body]")).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(links).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(opened).toEqual([opens, opens]);
      await expect(card).toBeVisible();
    } finally {
      await close();
    }
  });
}
