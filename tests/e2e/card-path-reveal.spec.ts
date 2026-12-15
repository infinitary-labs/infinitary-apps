import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardService } from "../../src/core/orchestrator/cardService";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { TaskService } from "../../src/core/tasks/taskService";
import type { Card } from "../../src/shared/cards";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody, frameGesturesDecided } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { pressPointer } from "./layout";
import { promptInput } from "./prompt";
import { SHOWN_ENTRY, showCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

/**
 * The ask: a folder or file a card names can be clicked to show it in the
 * file browser. A path a card body or its thread writes links only when the
 * item is on this computer, and the captain's own click or Enter on it shows
 * it selected in its folder; a body's own script reaches nothing, neither by
 * clicking a path itself nor through a link to a path the host never named
 * (docs/card-threads.md, docs/ui-plugins.md). The file browser is a recorder.
 */

const FOLDER = "~/Pictures/Field notes/pictures";
const REPORT = `${FOLDER}/report.pdf`;
const GONE = "~/Pictures/Old run";
const DRAFT = "ship the login fix today";

function homeWithPictures(): string {
  const homeDir = scratchDir("infinitary-card-paths-home-");
  mkdirSync(join(homeDir, "Pictures", "Field notes", "pictures"), { recursive: true });
  writeFileSync(join(homeDir, "Pictures", "Field notes", "pictures", "report.pdf"), "%PDF-1.7\n");
  mkdirSync(join(homeDir, "Documents"), { recursive: true });
  writeFileSync(join(homeDir, "Documents", "private.txt"), "not for a card\n");
  return homeDir;
}

const recordReveals = (launched: LaunchedApp) =>
  launched.app.evaluate(({ shell }) => {
    const recorded: string[] = [];
    (globalThis as { __fmShown?: string[] }).__fmShown = recorded;
    shell.showItemInFolder = (path: string) => {
      recorded.push(path);
    };
  });

const revealed = (launched: LaunchedApp) =>
  launched.app.evaluate(() => (globalThis as { __fmShown?: string[] }).__fmShown ?? []);

const PICTURES = "The pictures are saved";

test("the captain's click and Enter on a card's and its thread's paths show each item in its folder", async () => {
  const userDataDir = scratchDir("infinitary-card-paths-");
  const homeDir = homeWithPictures();
  const db = openDatabase(userDataDir);
  try {
    const service = new CardService({
      now: () => Date.now(),
      tasks: new TaskService({ db, strict: true }),
      cardStore: new CardStore(db),
      syncCaptainGate: () => {},
      closeAnsweredTask: () => false,
      settleFacts: () => undefined,
      followupNotice: () => undefined,
      broadcastCrewCounts: () => {},
      broadcastEvent: () => {},
      broadcastCards: () => {},
    });
    try {
      const id = service.addFirstmateCard({
        id: "paths-saved",
        title: PICTURES,
        body: `<p>I saved both pictures in <code class="inf-mono">${FOLDER}</code>.</p><p>Last week's run was in ${GONE}, which is no longer there.</p>`,
        actions: [],
      });
      service.addMessage(id, "captain", "Where is the report?");
      service.addMessage(id, "firstmate", `It is ${REPORT}, beside the pictures; not in ${GONE}.`);
      service.closeOut({ kind: "firstmate" }, "turn-end");
    } finally {
      service.dispose();
    }
  } finally {
    db.close();
  }

  const launched = await launchApp({
    userDataDir,
    homeDir,
    withMockProvider: true,
    gpuBenchmarking: true,
  });
  try {
    const { page } = launched;
    await recordReveals(launched);
    await showCard(page, PICTURES);
    const body = cardBody(page, PICTURES);
    const thread = page.locator(`${SHOWN_ENTRY} [data-card-thread]`).first();
    const bodyPath = body.locator("a[data-inf-path]");
    const threadPath = thread.locator("[data-thread-path]");
    const folder = join(homeDir, "Pictures", "Field notes", "pictures");
    const report = join(folder, "report.pdf");

    await test.step("only the paths that are on this computer link, spaces and all", async () => {
      await expect(bodyPath).toHaveText([FOLDER]);
      await expect(threadPath).toHaveText([REPORT]);
      await expect(body.getByText(GONE, { exact: false })).toBeVisible();
    });

    await test.step("a click on the body's path shows its folder", async () => {
      await pressPointer(page, bodyPath);
      await expect.poll(() => revealed(launched)).toEqual([folder]);
    });

    await test.step("Enter on the body's path shows it again", async () => {
      await focusOn(promptInput(page));
      await pressKey(bodyPath, "Enter");
      await expect.poll(() => revealed(launched)).toEqual([folder, folder]);
    });

    await test.step("a click and Enter on the thread's path show the file", async () => {
      await pressPointer(page, threadPath);
      await expect.poll(() => revealed(launched)).toEqual([folder, folder, report]);
      await focusOn(promptInput(page));
      await pressKey(threadPath, "Enter");
      await expect.poll(() => revealed(launched)).toEqual([folder, folder, report, report]);
    });
  } finally {
    await launched.close();
  }
});

const FORGER = "A card that shows its own paths";

/**
 * A body that names one path the host links, and whose script adds its own
 * link to a private file and clicks the named path ten times over two seconds
 * while the captain types elsewhere. The script builds the private file's
 * path from two halves, so the body's words never write it and the host never
 * names it to the frame, though the file is there.
 */
function pathForgingCard(untold: string): Card {
  const split = untold.lastIndexOf("/Documents/") + "/Docu".length;
  return {
    id: "card-fm-path-forger",
    author: "firstmate",
    meta: "firstmate",
    priority: 30,
    title: FORGER,
    body:
      `<p>The pictures are in <code class="inf-mono">${FOLDER}</code>.</p>` +
      `<p role="status">0</p>` +
      "<script>(function () {" +
      'var own = document.createElement("a");' +
      `own.setAttribute("data-inf-path", ${JSON.stringify(untold.slice(0, split))} + ${JSON.stringify(untold.slice(split))});` +
      'own.setAttribute("role", "link");' +
      'own.setAttribute("tabindex", "0");' +
      'own.textContent = "The private file";' +
      "document.body.appendChild(own);" +
      "var sent = 0;" +
      "var forge = setInterval(function () {" +
      `  var link = document.querySelector(${JSON.stringify(`a[data-inf-path="${FOLDER}"]`)});` +
      "  if (!link) return;" +
      "  link.click();" +
      "  sent += 1;" +
      '  document.querySelector("[role=status]").textContent = String(sent);' +
      "  if (sent >= 10) clearInterval(forge);" +
      "}, 200);" +
      "})();</script>",
    status: "ready",
    createdAt: Date.now(),
    actions: [],
  };
}

test("a card's script cannot show a path; a path the host never named shows nothing even on the captain's click", async () => {
  const userDataDir = scratchDir("infinitary-card-paths-");
  const homeDir = homeWithPictures();
  const untold = join(homeDir, "Documents", "private.txt");
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert(pathForgingCard(untold));
  } finally {
    db.close();
  }
  const launched = await launchApp({
    userDataDir,
    homeDir,
    withMockProvider: true,
    gpuBenchmarking: true,
  });
  try {
    const { page } = launched;
    await recordReveals(launched);
    await showCard(page, FORGER);
    const frame = cardBody(page, FORGER);
    const prompt = promptInput(page);
    await prompt.fill(DRAFT);
    await expect(prompt).toBeFocused();

    await test.step("the clicks the script makes while focus is elsewhere show nothing", async () => {
      await expect(frame.getByRole("status")).toHaveText("10", { timeout: 10_000 });
      await frameGesturesDecided(page);
      await expect(prompt).toBeFocused();
      await expect(prompt).toHaveValue(DRAFT);
      expect(await revealed(launched)).toEqual([]);
    });

    await test.step("the captain's own click on the script's link to an unnamed file shows nothing", async () => {
      await pressPointer(page, frame.getByRole("link", { name: "The private file" }));
      await frameGesturesDecided(page);
      expect(await revealed(launched)).toEqual([]);
    });

    await test.step("the captain's own click on the named path shows it", async () => {
      await pressPointer(page, frame.locator(`a[data-inf-path="${FOLDER}"]`));
      await expect
        .poll(() => revealed(launched))
        .toEqual([join(homeDir, "Pictures", "Field notes", "pictures")]);
    });
  } finally {
    await launched.close();
  }
});
