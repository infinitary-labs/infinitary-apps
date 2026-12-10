import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import { seedMockModelCatalog } from "./accountFixtures";
import { endCommands, run, runEnv } from "./commandRun";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import { ADVANCE_OFFER, deferredOfferOrder, PUBLISH_LATEST } from "./scenarios/deferredOfferOrder";
import { DESTINATION_STORY_MARKER, DESTINATION_STORY_TITLE } from "./scenarios/destinationStory";
import { shownCard } from "./stack";
import { pressWindowKey } from "./windowKeys";

// INA-4: a released intermediate offer must not return or approve a newer head.
test("a deferred merge card waits for the latest released offer", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("deferred-order-");
  const repo = join(userDataDir, "meterlab");
  const bare = join(userDataDir, "remote.git");
  const origin = "https://github.example.com/octo/meterlab.git";
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" })
      .toString()
      .trim();
  git("init", "--initial-branch=main", repo);
  git("-C", repo, "config", "user.name", "Test");
  git("-C", repo, "config", "user.email", "test@localhost");
  git("-C", repo, "commit", "--allow-empty", "-m", "chore: seed meter");
  git("init", "--bare", "--initial-branch=main", bare);
  git("-C", repo, "remote", "add", "origin", origin);
  git("-C", repo, "config", `url.${bare}.insteadOf`, origin);
  git("-C", repo, "push", "origin", "HEAD:refs/heads/main");
  git("-C", repo, "fetch", "origin");
  const github = await startGitHubStub({ host: "github.example.com" });
  github.headOf((branch) => git("-C", bare, "rev-parse", `refs/heads/${branch}`));
  seedGitHubSignIn(userDataDir, "ghp_e2e_enterprise_key_0123456789", "github.example.com");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repo,
    name: "meterlab",
    setupKind: "init",
    origin,
    runsOn: null,
    delivery: "direct-pr",
    autonomy: false,
    rigor: "quick",
    addedAt: 1,
  });
  db.close();
  const provider = await startMockProvider({ scenarios: [deferredOfferOrder] });
  seedMockModelCatalog(userDataDir, mockModelsJson(provider.port));
  const host = run(await runEnv(userDataDir, { ...github.env, ...SHORT_TICK }));
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    await host.started();
    app = await launchApp({ userDataDir, reuseMockProvider: provider, env: github.env });
    const page = app.page;
    await promptInput(page).fill(`${SPAWN_PROMPT_MARKER} meterlab ${DESTINATION_STORY_MARKER}`);
    await promptInput(page).press("Enter");
    const card = shownCard(page, DESTINATION_STORY_TITLE);
    await expect(card).toBeVisible({ timeout: 90_000 });
    const original = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (entry) => entry.title === DESTINATION_STORY_TITLE,
    );
    expect(original?.taskId).toBeTruthy();
    if (!original?.taskId || !original.lifecycleId || !original.offerId)
      throw new Error("The original offer has no identity");
    const taskId = original.taskId;
    const task = () => readSavedData(userDataDir, (saved) => new TaskStore(saved).get(taskId));
    const worktree = task()?.worktreeDir;
    if (!worktree) throw new Error("The task has no worktree");
    git("-C", worktree, "commit", "--allow-empty", "-m", "fix: include the dial");
    git("-C", worktree, "push", "origin", "HEAD");
    const intermediate = git("-C", worktree, "rev-parse", "HEAD");
    await promptInput(page).fill(ADVANCE_OFFER);
    await promptInput(page).press("Enter");
    await expect.poll(() => task()?.delivery?.headSha, { timeout: 90_000 }).toBe(intermediate);
    await expect.poll(() => provider.heldThreadAnswers(), { timeout: 90_000 }).toBe(1);
    await expect(
      card.getByRole("button", { name: "Show when up to date", exact: true }),
    ).toBeVisible();
    await pressWindowKey(app.app, "1", ["meta"]);
    await expect(card).not.toBeVisible();
    provider.releaseThreadAnswer();
    await expect
      .poll(
        () => task()?.delivery?.completionOffers?.some((offer) => offer.headSha === intermediate),
        { timeout: 90_000 },
      )
      .toBe(true);
    await expect.poll(() => provider.heldThreadAnswers(), { timeout: 90_000 }).toBe(1);
    git("-C", worktree, "commit", "--allow-empty", "-m", "fix: include the gauge");
    git("-C", worktree, "push", "origin", "HEAD");
    const latest = git("-C", worktree, "rev-parse", "HEAD");
    expect(latest).not.toBe(intermediate);
    provider.releaseThreadAnswer();
    await expect.poll(() => task()?.delivery?.headSha, { timeout: 90_000 }).toBe(latest);
    await expect.poll(() => provider.heldThreadAnswers(), { timeout: 90_000 }).toBe(1);
    provider.releaseThreadAnswer();
    const intermediateOffer = task()?.delivery?.completionOffers?.find(
      (offer) => offer.headSha === intermediate,
    )?.offerId;
    if (!intermediateOffer) throw new Error("The intermediate story has no offer");
    await expect
      .poll(
        () =>
          readSavedData(userDataDir, (saved) =>
            saved
              .prepare(
                `SELECT offer_id FROM card_observations WHERE card_id = ? AND lifecycle_id = ? AND kind = 'availability' AND json_extract(payload_json, '$.state') = 'available' ORDER BY seq DESC LIMIT 1`,
              )
              .get(original.id, original.lifecycleId),
          ),
        { timeout: 90_000 },
      )
      .toMatchObject({ offer_id: intermediateOffer });
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.cards.list())).find(
            (entry) => entry.id === original.id,
          )?.minimized,
      )
      .toBe(true);
    const after = (await page.evaluate(() => window.infinitary.cards.list())).find(
      (entry) => entry.id === original.id,
    );
    expect(after?.lifecycleId).toBe(original.lifecycleId);
    expect(after?.offerId).toBe(intermediateOffer);
    expect(
      readSavedData(userDataDir, (saved) =>
        saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get(original.id),
      ),
    ).toMatchObject({ chosen_action: null });
    expect(task()?.delivery?.headSha).toBe(latest);
    expect(task()?.delivery?.mergeAuthorization).toBeUndefined();
    expect(task()?.delivery?.mergeClick).toBeUndefined();
    expect(github.requests().filter((request) => request.includes("/merge"))).toHaveLength(0);

    const minimizedTransitions = [true];
    await page.exposeFunction("recordDeferredState", (minimized: boolean) => {
      if (minimizedTransitions.at(-1) !== minimized) minimizedTransitions.push(minimized);
    });
    await page.evaluate((id) => {
      window.infinitary.cards.onCards((cards) => {
        const current = cards.find((entry) => entry.id === id);
        if (current)
          void (
            window as unknown as { recordDeferredState: (minimized: boolean) => Promise<void> }
          ).recordDeferredState(current.minimized === true);
      });
    }, original.id);
    await promptInput(page).fill(PUBLISH_LATEST);
    await promptInput(page).press("Enter");
    await expect
      .poll(
        () =>
          task()?.delivery?.completionOffers?.find((offer) => offer.headSha === latest)?.offerId,
        { timeout: 90_000 },
      )
      .toBeTruthy();
    const latestOffer = task()?.delivery?.completionOffers?.find(
      (offer) => offer.headSha === latest,
    )?.offerId;
    await expect(card).toBeVisible({ timeout: 90_000 });
    const returned = (await page.evaluate(() => window.infinitary.cards.list())).filter(
      (entry) => entry.id === original.id,
    );
    expect(returned).toHaveLength(1);
    expect(returned[0]).toMatchObject({ lifecycleId: original.lifecycleId, offerId: latestOffer });
    expect(returned[0]?.minimized).not.toBe(true);
    await expect.poll(() => minimizedTransitions).toEqual([true, false]);
    await expect(
      card.getByRole("button", { name: "Merge the pull request", exact: true }),
    ).toBeVisible();
    expect(task()?.delivery?.deferredMergeCards ?? []).toHaveLength(0);
    expect(
      readSavedData(userDataDir, (saved) =>
        saved.prepare("SELECT chosen_action FROM cards WHERE id = ?").get(original.id),
      ),
    ).toMatchObject({ chosen_action: null });
    expect(task()?.delivery?.mergeAuthorization).toBeUndefined();
    expect(task()?.delivery?.mergeClick).toBeUndefined();
    expect(github.requests().filter((request) => request.includes("/merge"))).toHaveLength(0);
  } finally {
    if (app) await app.close();
    if (host.child.exitCode === null) {
      host.child.kill("SIGTERM");
      await host.exited;
    }
    endCommands();
    await provider.close();
    await github.close();
  }
});
