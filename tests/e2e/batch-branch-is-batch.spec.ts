import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import batchesManifest from "../../resources/runbooks/batches/panel/manifest.json" with {
  type: "json",
};
import * as words from "../../resources/runbooks/batches/panel/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import { launchChecking } from "./batchPanelChecking";
import { batchesPanel, CHANGES, PANEL, REPO, RUNNING } from "./batchPanelFixtures";
import { panelBody } from "./frames";
import { regionShot } from "./pictures";
import { readSavedData } from "./savedData";
import { expectNoCard, shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

/** The card that discards the first change. */
const DISCARD = "Take the parser change out";

/**
 * The ask "whatever the branch has is the source of truth for what's in the batch", and its
 * approved plan: a withdrawn change's work never goes out, and the changes behind it keep their
 * places.
 *
 * - Promised result: with three changes in the waiting batch's branch, the first is discarded and
 *   Start now pressed right after. The batch opens with the other two, and its pushed branch holds
 *   one commit for each: none of the discarded change's, and none that takes it back.
 * - Data: `launchChecking`'s project, paused with three changes waiting, and a card that discards
 *   the first one's task; real git for the combine and the push, and a stand-in GitHub.
 * - Completion signal: the counts line's own words and the pull request the stand-in holds.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData, HOME and GitHub stand-in.
 */
test("a change discarded from the waiting batch is in no commit of the batch that starts", async () => {
  test.setTimeout(3 * 60_000);
  const { launched, github, userDataDir, repoDir } = await launchChecking({
    paused: true,
    seed: (db) =>
      new CardStore(db).upsert({
        id: "card-discard",
        taskId: "t-parser",
        title: DISCARD,
        author: "firstmate",
        priority: 50,
        meta: "firstmate",
        body: "<p>The parser change is no longer wanted.</p>",
        status: "ready",
        createdAt: Date.now(),
        actions: [
          {
            id: "discard",
            label: "Discard",
            danger: true,
            effect: { kind: "settle", mode: "discard" },
          },
        ],
      }),
  });
  const { page } = launched;
  const evidence =
    test.info().repeatEachIndex === 0 ? process.env.INFINITARY_TASK_EVIDENCE_DIR : undefined;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repoDir, ...args], { stdio: "pipe" })
      .toString()
      .trim();
  const WAITING = "refs/infinitary/practice/head";
  const titlesOn = (branch: string) =>
    git("for-each-ref", branch) &&
    git("log", "--reverse", "--format=%s", `main..${branch}`).split("\n");
  try {
    const panel = batchesPanel(page);
    await expect(panel).toBeAttached({ timeout: 30_000 });
    if ((await panel.getAttribute("data-side-panel-collapsed")) !== null)
      await panel.getByRole("button", { name: `Expand ${batchesManifest.title}` }).click();
    const body = panelBody(page, PANEL);
    const counts = body.locator("[data-batches-line-practice]");
    await expect(counts).toHaveText(words.batchesPanelPracticeFits({ count: 3 }), {
      timeout: 30_000,
    });
    await expect
      .poll(() => titlesOn(WAITING), { timeout: 20_000 })
      .toEqual([CHANGES.parser, CHANGES.export, CHANGES.legend]);

    const discard = shownCard(page, DISCARD).getByRole("button", {
      name: "Discard",
      exact: true,
    });
    await discard.click();
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await discard.click();
    await expectNoCard(page, DISCARD);
    await expect
      .poll(() => page.evaluate(() => window.infinitary.tasks.detail("t-parser")))
      .toMatchObject({ status: "dropped" });
    github.setChecks(RUNNING.map((check) => ({ ...check })));
    const start = body.locator(`[data-batches-stop="start-now:${REPO}"]`);
    await focusOn(start);
    await pressKey(start, "Enter");

    await expect.poll(() => github.pulls().length, { timeout: 30_000 }).toBe(1);
    const branch = `refs/heads/${github.pulls()[0]?.branch}`;
    expect(titlesOn(branch)).toEqual([CHANGES.export, CHANGES.legend]);
    expect(git("diff", "--name-only", "main", branch).split("\n")).toEqual([
      "export.txt",
      "legend.txt",
    ]);
    const batch = () =>
      readSavedData(userDataDir, (db) => new RepoRegistry(db, userDataDir).get(REPO)?.batch);
    expect(batch()?.open?.members.map(({ taskId }) => taskId)).toEqual(["t-export", "t-legend"]);
    await expect(body.locator("[data-batches-open]")).toBeVisible();
    if (evidence) await regionShot(panel, join(evidence, "batches-panel-discarded-after.png"));
  } finally {
    await launched.close();
    await github.close();
  }
});
