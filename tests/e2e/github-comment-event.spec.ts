import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { STUB_LOGIN, seedGitHubSignIn } from "./githubStub";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { minimumWindowSize, resizeWindow } from "./layout";
import { heroShot, regionShot } from "./pictures";
import { readSavedData } from "./savedData";
import { type AutomationEventsSeen, automationEvents } from "./scenarios/automationEvents";
import { settingsSection } from "./settings";
import { focusOn, pressKey, runFromSearch, typeInto } from "./windowKeys";

/**
 * Issue #3522, as a person uses it: Settings offers
 * "A comment arrives", and a rule saved there delivers each new comment on a
 * participating pull request once. The stand-in speaks GitHub's REST shapes.
 * A scripted first mate only records the wake; it does not decide what the
 * comment means.
 */

const REPO = "octo/hello";
const PULL = 7;
const MAINTAINER = 8188905827;
const REVIEW = 8188905830;
const LINE = 8188905840;
const BOT = 8188905999;
const OWN = 8188905800;
const STORY = 8188905801;
const SHELL = 8188905802;

let launched: LaunchedApp | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("a saved comment rule delivers each new pull request comment once", async () => {
  const userDataDir = scratchDir("github-comment-event-");
  seedGitHubSignIn(userDataDir);
  const github = await startCommentStandIn();
  const seen: AutomationEventsSeen = { turns: [] };
  try {
    launched = await launchApp({
      userDataDir,
      withMockProvider: true,
      scenarios: [automationEvents(seen)],
      env: { ...SHORT_TICK, INFINITARY_GITHUB_API_URL: github.url },
    });
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 1440, height: 900 });
    await runFromSearch(app, page, "settings.automation");
    const tab = settingsSection(page, "automation");
    await pressKey(tab.locator("[data-automation-new]"), "Enter");
    const sheet = tab.locator('[data-automation-sheet="new"]');
    const name = sheet.locator("#automation-name");
    await focusOn(name);
    await typeInto(name, "Pull request comments");
    await pressKey(sheet.locator("#automation-when"), "w");
    const event = sheet.locator("[data-automation-event]");
    await event.selectOption("github/comment_received");
    await expect(
      sheet.getByLabel("Repository (owner/name or blank for all; only threads you take part in)"),
    ).toBeVisible();
    await heroShot(app, page, {
      region: sheet,
      anchors: [sheet.locator("#automation-name")],
      name: "github-comment-arrives",
    });
    await regionShot(sheet, test.info().outputPath("after-roomy.png"));
    await resizeWindow(app, page, await minimumWindowSize(app));
    await regionShot(event, test.info().outputPath("after-narrow.png"));
    await resizeWindow(app, page, { width: 1440, height: 900 });
    const prompt = sheet.locator("#automation-prompt");
    await focusOn(prompt);
    await typeInto(prompt, "Comments: {{events}}");
    await pressKey(sheet.locator("[data-automation-enable]"), "Enter");
    await pressKey(sheet.locator("[data-automation-turn-on]"), "Enter");

    const rules = () =>
      page.evaluate(async () => (await window.infinitary.automation.list()).rules);
    await expect.poll(async () => (await rules()).map((rule) => rule.state)).toEqual(["enabled"]);
    const [rule] = await rules();
    if (!rule) throw new Error("the rule was not saved");
    await expect
      .poll(
        () =>
          readSavedData(
            userDataDir,
            (db) =>
              (
                db.prepare("SELECT event_cursor FROM schedules WHERE id = ?").get(rule.id) as
                  | { event_cursor: string | null }
                  | undefined
              )?.event_cursor ?? null,
          ),
        { timeout: 30_000 },
      )
      .not.toBeNull();

    const at = new Date(Date.now() + 60_000).toISOString();
    github.publish(at);
    await expect.poll(() => seen.turns.length, { timeout: 30_000 }).toBe(1);
    const wake = seen.turns[0] ?? "";
    expect(wake).toContain(`id comment:${MAINTAINER}`);
    expect(wake).toContain(`id review:${REVIEW}`);
    expect(wake).toContain(`id line:${LINE}`);
    expect(wake).toContain(`id comment:${BOT}`);
    expect(wake).not.toContain(`comment:${OWN}`);
    expect(wake).toContain(`id comment:${STORY}`);
    expect(wake).not.toContain(`review:${SHELL}`);
    expect(wake).toContain("Comments:");
  } finally {
    await github.close();
  }
});

function startCommentStandIn(): Promise<{
  url: string;
  publish: (at: string) => void;
  close: () => Promise<void>;
}> {
  let published: string | undefined;
  const row = (id: number, login: string, body: string, at: string) => ({
    id,
    user: { login },
    body,
    html_url: `https://github.com/${REPO}/pull/${PULL}#issuecomment-${id}`,
    created_at: at,
    updated_at: at,
  });
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    const url = new URL(req.url ?? "/", "http://stand-in");
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && url.pathname === "/user") {
      send(200, { login: STUB_LOGIN, id: 1 });
      return;
    }
    if (!published) {
      send(200, []);
      return;
    }
    if (url.pathname === "/notifications") {
      send(200, [
        {
          updated_at: published,
          repository: { full_name: REPO },
          subject: {
            title: "Please fix these four things",
            url: `https://api.github.com/repos/${REPO}/pulls/${PULL}`,
            latest_comment_url: `https://api.github.com/repos/${REPO}/issues/comments/${BOT}`,
            type: "PullRequest",
          },
        },
      ]);
      return;
    }
    if (url.pathname === `/repos/${REPO}/issues/${PULL}/comments`) {
      send(200, [
        row(MAINTAINER, "reviewer", "Please fix these four things", published),
        row(OWN, STUB_LOGIN, "I will take this", published),
        row(STORY, "infinitary", "<!-- infinitary-story:task-1:start -->\n## Why", published),
        row(BOT, "github-actions[bot]", "CI passed", published),
      ]);
      return;
    }
    if (url.pathname === `/repos/${REPO}/pulls/${PULL}/comments`) {
      send(200, [row(LINE, "reviewer", "This line still fails", published)]);
      return;
    }
    if (url.pathname === `/repos/${REPO}/pulls/${PULL}/reviews`) {
      send(200, [
        { ...row(SHELL, "reviewer", "", published), state: "COMMENTED", submitted_at: published },
        {
          ...row(REVIEW, "reviewer", "The approach looks right", published),
          state: "APPROVED",
          submitted_at: published,
        },
      ]);
      return;
    }
    send(200, []);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        publish: (at) => {
          published = at;
        },
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}
