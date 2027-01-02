import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { CREWMATE_TAB_LABEL } from "../../src/shared/crewTranscript";
import { INFO_TAB_LABEL } from "../../src/shared/taskBrowser";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { crewComposer, crewmateView } from "./crewmateTab";
import { THREAD_CARD_TITLE, THREAD_PROMPT_MARKER } from "./crewScripts";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { pressRow, recordCard, reportLine, taskKey } from "./rails";
import { cardReply, shownCard, shownEntry } from "./stack";
import { showTabByKeys, taskTabs } from "./taskBrowser";
import { focusOn, typeInto } from "./windowKeys";
import {
  ask,
  homeAndComputer,
  projectWithOrigin,
  stopHomesAndComputers,
} from "./workComputerSecrets";

/**
 * Issue 1387: a crewmate runs a project skill kept for the user alone
 * (`disable-model-invocation: true`) when the person names it in their own
 * typed words - in the message that starts the task, in the Crewmate tab
 * as `/deploy ...` or `$deploy $release-notes`, or in a reply under its card. Read from the request bodies
 * the stand-in model received; the crewmate is a Pi session.
 */

test.afterEach(stopHomesAndComputers);

// A user-only skill as Claude Code's skills documentation writes one.
const DEPLOY = `---
name: deploy
description: Deploy the application to production
disable-model-invocation: true
---

Deploy $ARGUMENTS to production:

1. Run the test suite
2. Build the application
3. Push to the deployment target
`;
const RELEASE_NOTES = `---
name: release-notes
description: Write the release note for the current branch
disable-model-invocation: true
---

Read the branch's commits and write one release note in release-notes/changes/.
`;

/** A project whose committed skills are the two above. */
function printShop(): string {
  const dir = join(scratchDir("infinitary-named-skills-"), "print-shop");
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args]);
  git("init", "--initial-branch=main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@localhost");
  writeFileSync(join(dir, "README.md"), "# Print shop\n");
  for (const [name, text] of [
    ["deploy", DEPLOY],
    ["release-notes", RELEASE_NOTES],
  ] as const) {
    mkdirSync(join(dir, ".agents", "skills", name), { recursive: true });
    writeFileSync(join(dir, ".agents", "skills", name, "SKILL.md"), text);
  }
  git("add", "-A");
  git("commit", "-m", "init");
  return dir;
}

type Request = { messages?: Array<{ role: string; content: string | Array<{ text?: string }> }> };

/** A request's last user message as one text. */
function lastUserText(request: Request): string {
  const user = (request.messages ?? []).filter((message) => message.role === "user").at(-1);
  if (!user) return "";
  return typeof user.content === "string"
    ? user.content
    : user.content.map((part) => part.text ?? "").join("");
}

/** The first request whose last user message `holds` accepts. */
async function requestWith(
  launched: LaunchedApp,
  holds: (text: string) => boolean,
  timeout = 30_000,
) {
  let found: Request | undefined;
  await expect
    .poll(
      () => {
        found = (launched.mockProvider?.requestBodies() ?? [])
          .map((body) => JSON.parse(body) as Request)
          .find((request) => holds(lastUserText(request)));
        return found !== undefined;
      },
      { timeout },
    )
    .toBe(true);
  return found as Request;
}

/** A request body in the test's evidence folder, which a passing journeys run keeps. */
function keep(testInfo: TestInfo, name: string, request: Request): void {
  const path = testInfo.outputPath("evidence", name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(request, null, 2)}\n`);
}

async function sayInCrewmateTab(page: Page, key: string, id: string, words: string) {
  await pressRow(page, key);
  await expect(recordCard(page)).toHaveAttribute("data-task-record", id);
  const { strip, selected } = taskTabs(page);
  await expect(selected).toHaveText(INFO_TAB_LABEL);
  await expect(strip.locator('[data-task-tab="crewmate"]')).toHaveText(CREWMATE_TAB_LABEL);
  await showTabByKeys(page, "crewmate");
  const field = crewComposer(crewmateView(page, id));
  await focusOn(field);
  await typeInto(field, words);
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("");
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture signature.
test("skills the person names by /name or $name reach the crewmate whole", async ({}, testInfo) => {
  test.setTimeout(3 * 60_000);
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { page } = launched;
    const repo = printShop();
    await page.evaluate((path) => window.infinitary.repos.setup({ kind: "adopt", path }), repo);
    const title = "$deploy staging from print-shop";

    const key =
      await test.step("a task started from a typed $deploy serves it in its first prompt", async () => {
        await waitForFirstmateIdle(page);
        const input = promptInput(page);
        await input.click();
        await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
        await input.press("Enter");
        const key = await taskKey(page, title);
        const first = await requestWith(launched, (text) =>
          text.includes('<named_skill name="deploy"'),
        );
        keep(testInfo, "first-prompt.json", first);
        expect(lastUserText(first)).toContain("1. Run the test suite");
        // The first mate was told to keep the name the captain typed.
        const asked = await requestWith(launched, (text) => text.includes("[skill names]"));
        expect(lastUserText(asked)).toContain(title);
        await expect(reportLine(page, key)).toBeVisible({ timeout: 30_000 });
        await waitForFirstmateIdle(page, 30_000);
        return key;
      });
    const id = await page.evaluate(
      async (wanted) =>
        (await window.infinitary.tasks.board()).tasks.find((task) => task.key === wanted)?.id,
      key,
    );
    expect(id).toBeDefined();

    await test.step("a Crewmate tab line /deploy serves the skill with its arguments", async () => {
      await sayInCrewmateTab(page, key, id as string, "/deploy production tonight");
      const request = await requestWith(launched, (text) =>
        text.includes("Deploy production tonight to production:"),
      );
      keep(testInfo, "tab-slash.json", request);
      expect(lastUserText(request)).toContain('<named_skill name="deploy"');
    });

    await test.step("a Crewmate tab line of $names serves each, and says which is not served", async () => {
      await sayInCrewmateTab(page, key, id as string, "$release-notes $deploy $lint");
      const request = await requestWith(launched, (text) =>
        text.includes('<named_skill name="release-notes"'),
      );
      keep(testInfo, "tab-dollar.json", request);
      const text = lastUserText(request);
      expect(text).toContain('<named_skill name="deploy"');
      expect(text).toContain("The captain also named the skill lint, which is not served");
    });

    await test.step("a reply /deploy under the crewmate's card serves the skill", async () => {
      await waitForFirstmateIdle(page, 30_000);
      // The task card stays in front of a new card until it is hidden.
      await shownEntry(page).getByRole("button", { name: "Hide", exact: true }).click();
      const input = promptInput(page);
      await input.click();
      await input.fill(`${SPAWN_PROMPT_MARKER} ${THREAD_PROMPT_MARKER} from print-shop`);
      await input.press("Enter");
      await expect(shownCard(page, THREAD_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
      const reply = cardReply(page);
      await reply.field.click();
      await reply.field.fill("/deploy tonight");
      await reply.send.click();
      const request = await requestWith(launched, (text) =>
        text.includes("Deploy tonight to production:"),
      );
      keep(testInfo, "card-reply.json", request);
    });
  } finally {
    await launched.close();
  }
});

// The app reads named skills only on the first mate's computer, so a task that
// runs on another one is told they are not served there. The Mac mini's working
// copy sits on this disk and holds deploy, so a home that read it anyway would
// serve it.
test("a task on another computer is told the skills it names are not served there", async () => {
  test.setTimeout(4 * 60_000);
  const { app, deviceId } = await homeAndComputer([], { secrets: false });
  const repo = await app.page.evaluate(
    async ({ path, device }) => {
      const result = await window.infinitary.repos.setup({ kind: "adopt", path, name: "website" });
      await window.infinitary.devices.runsOn(result.repo.id, device);
      return result.repo.id;
    },
    { path: projectWithOrigin({ ".agents/skills/deploy/SKILL.md": DEPLOY }), device: deviceId },
  );
  const words = "Ship website with $deploy staging.";
  // e2e-typed-words: the captain names a skill for a task in the project that runs on the Mac mini
  await ask(app, words, [
    {
      name: "spawn_crewmate",
      args: {
        title: "Ship website",
        goal: "Ship website to staging.",
        user_words: words,
        repo_id: repo,
        shape: { skipped_plan_because: "One deploy" },
      },
    },
  ]);
  // The crewmate's prompt, served or not, rather than the kind question before it.
  const first = await requestWith(
    app,
    (text) =>
      text.includes("Ship website to staging.") &&
      (text.includes("the skill deploy") || text.includes('<named_skill name="deploy"')),
    120_000,
  );
  const text = lastUserText(first);
  expect(text).toContain(
    "The captain also named the skill deploy, which is not served: your task runs on another computer",
  );
  expect(text).not.toContain("<named_skill");
});
