import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { openDatabase } from "../../src/core/storage/db";
import { repoProjectId } from "../../src/core/storage/projectStore";
import * as panelWords from "../../src/panels/knowledge/messages.generated";
import * as appWords from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { browser, browserCard, inspector, KNOWLEDGE_PANEL, row, tab } from "./knowledgeBrowser";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { panelHeaderButton } from "./panelCards";
import { seedProject } from "./projectSeed";
import { isTaskRequest, latestContext, providerMessages, served } from "./providerRequest";
import { settingsSection } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * Issue #1480: someone grouped several repositories into one project and
 * asked for a rule over all of them but one. The first mate saves it for
 * the project by its task key, leaving the website out, through the same
 * app action every direction change takes; the browser names the project
 * and the repository left out, and the first mate's next context reads it.
 * Settings' line for the whole project, named apart from its same-named
 * repository, opens its own directions, and of two crewmates the captain
 * then starts, only the one outside the left-out repository is served the
 * rule.
 */

const HARBOR = { id: "repo-harbor", name: "harbor", key: "HAR" };
const WEBSITE = { id: "repo-website", name: "website" };
const TIDE = { id: "repo-tide", name: "tide" };
const DOCK = { id: "repo-dock", name: "dock", key: "DOCK" };
const HARBOR_PROJECT = repoProjectId(HARBOR.id);

// e2e-typed-words: the captain's own words for the rule; they only share a phrase with the product's
const ASK = "In the harbor project, never merge on your own, except in the website.";
// e2e-typed-words: the rule the scripted first mate keeps; it only shares a phrase with the product's
const RULE = "Never merge a pull request on your own; the captain merges.";
// e2e-typed-words: the title of the work the captain commissions in one repository
const crewTitle = (repo: string) => `Check the release notes in ${repo}`;

function gitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  // e2e-fixture: input -- each repository needs a folder with one commit, as a person's clone has
  writeFileSync(join(dir, "README.md"), "# Project\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@localhost", ...args], {
      stdio: "pipe",
    });
  git("init", "--initial-branch=main");
  git("add", ".");
  git("commit", "-m", "init");
  return dir;
}

test("a direction for a whole project leaves the chosen repository out", async () => {
  const userDataDir = scratchDir("infinitary-project-directions-");
  const db = openDatabase(userDataDir);
  let added = 1;
  for (const repo of [HARBOR, WEBSITE, TIDE, DOCK])
    seedProject(db, {
      ...repo,
      path: gitRepo(join(userDataDir, "projects", repo.name)),
      runsOn: null,
      addedAt: added++,
      ...(repo === WEBSITE || repo === TIDE ? { project: HARBOR_PROJECT } : {}),
    });
  db.close();
  // Settings lists the directions that let a write go under a connected GitHub.
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();

  const app = await launchApp({ userDataDir, withMockProvider: true, env: github.env });
  try {
    await waitForFirstmateIdle(app.page);
    if (!app.mockProvider) throw new Error("This journey needs its scripted provider");
    const input = served({
      kind: "user",
      origin: "captain",
      body: renderWake(captainTurn(ASK, false)),
    });
    const answer = app.mockProvider.scriptFirstmateTurn(input, [
      {
        name: "app_change",
        args: {
          action: "direction",
          value: { op: "add", scope: HARBOR.key, except: [WEBSITE.name], text: RULE, from: "turn" },
          evidence: "The captain asked for one rule over the harbor project but the website.",
        },
      },
    ]);
    const start = app.mockProvider.requestBodies().length;
    await askFirstmate(app.page, ASK);
    await expect.poll(() => answer.outcome().state).toBe("closed");
    expect(answer.outcome().results.join("\n")).toContain('"heard"');

    const listed = await app.page.evaluate(() =>
      window.infinitary.plugins.read("knowledge.directions", { scope: "all" }),
    );
    expect(listed.state === "ready" && listed.rows).toEqual([
      expect.objectContaining({
        text: RULE,
        scope: HARBOR_PROJECT,
        scopeName: HARBOR.name,
        except: [{ id: WEBSITE.id, name: WEBSITE.name }],
      }),
    ]);
    const id = listed.state === "ready" ? (listed.rows[0]?.id ?? "") : "";
    const under = async (scope: string) => {
      const page = await app.page.evaluate(
        (scope) => window.infinitary.plugins.read("knowledge.directions", { scope }),
        scope,
      );
      return page.state === "ready" ? page.rows.map((row) => row.id) : [];
    };
    expect(await under(TIDE.id)).toEqual([id]);
    expect(await under(WEBSITE.id)).toEqual([]);
    expect(await under(DOCK.id)).toEqual([]);

    // The first mate's next context carries the changed set whole, naming what it leaves out.
    const later = app.mockProvider.requestBodies().slice(start);
    const contexts = later.map(
      (body) => latestContext(body) as { directions?: string } | undefined,
    );
    expect(contexts.some((context) => context?.directions?.includes(`"except":"website"`))).toBe(
      true,
    );

    const open = panelHeaderButton(app.page, KNOWLEDGE_PANEL, "open").locator("button");
    await expect(open).toBeVisible({ timeout: 30_000 });
    await open.click();
    await expect(tab(app.page, "directions")).toHaveAttribute("aria-selected", "true");
    const named = panelWords.knowledgePanelDirectionScopeExcept({
      scope: HARBOR.name,
      repositories: WEBSITE.name,
    });
    await expect(row(app.page, id)).toContainText(named);
    await pressKey(tab(app.page, "directions"), "Enter");
    await pressKey(row(app.page, id), "Enter");
    await expect(inspector(app.page)).toContainText(named);
    await expect(browserCard(app.page)).toBeVisible();

    // Settings -> Integrations lists the heard direction as a yes under the
    // whole project, named apart from its same-named harbor repository, and
    // Show lands on the project's own directions, named the same way.
    await runFromSearch(app.app, app.page, "settings.integrations");
    const settings = settingsSection(app.page, "integrations");
    await pressKey(settings.locator('[data-integration-toggle="github"]'), "Enter");
    const line = settings.locator(`[data-integration-direction-yes="${HARBOR_PROJECT}"]`);
    await expect(line).toContainText(
      appWords.settingsIntegrationsDirectionYesProject({
        project: appWords.knowledgeWholeProjectName({ project: HARBOR.name }),
      }),
    );
    await pressKey(
      line.getByRole("button", { name: appWords.settingsIntegrationsDirectionYesOpen() }),
      "Enter",
    );
    const scopes = browser(app.page).locator("[data-knowledge-scope-select]");
    await expect(scopes).toHaveValue(HARBOR_PROJECT, { timeout: 30_000 });
    await expect(scopes.locator("option:checked")).toHaveText(
      panelWords.knowledgePanelWholeProjectName({ project: HARBOR.name }),
    );
    await expect(browser(app.page).locator("[data-knowledge-row]")).toHaveCount(1);
    await expect(row(app.page, id)).toBeVisible();

    // A crewmate started in the left-out website is never served the rule; one
    // started in tide, which the project's direction reaches, is.
    for (const repo of [WEBSITE, TIDE]) {
      await askFirstmate(app.page, `${SPAWN_PROMPT_MARKER} ${crewTitle(repo.name)}`);
    }
    const briefOf = async (repo: { id: string; name: string }) => {
      let body = "";
      await expect
        .poll(
          () => {
            body =
              app.mockProvider
                ?.requestBodies()
                .find((one) => isTaskRequest(one, crewTitle(repo.name))) ?? "";
            return body !== "";
          },
          { timeout: 60_000 },
        )
        .toBe(true);
      const board = await app.page.evaluate(() => window.infinitary.tasks.board());
      expect(board.tasks.find((task) => task.title === crewTitle(repo.name))?.repo?.name).toBe(
        repo.name,
      );
      return providerMessages(body)[0]?.text ?? "";
    };
    expect(await briefOf(TIDE)).toContain(RULE);
    expect(await briefOf(WEBSITE)).not.toContain(RULE);
  } finally {
    await app.close();
    await github.close();
  }
});
