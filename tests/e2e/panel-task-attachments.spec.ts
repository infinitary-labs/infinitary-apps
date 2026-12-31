import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { CardService } from "../../src/core/orchestrator/cardService";
import { appPathsFor, crewmateCardPicturesDir } from "../../src/core/paths";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { keepHandoverFiles } from "../../src/core/tasks/handoverFiles";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  cardFileNotSavedWords,
  cardFileSavedWords,
} from "../../src/renderer/src/cards/cardFileWords";
import { fileSizeWords } from "../../src/shared/attachments";
import { cardFileId, cardFileStoredName, cardFileTask } from "../../src/shared/cardFiles";
import { scratchDir } from "../helpers/scratchDirs";
import { shellJobsRunning } from "./browserScript";
import { writeFilesCalls } from "./crewCards";
import { cardBody, panelBody, panelElement } from "./frames";
import { launchApp } from "./launch";
import { type Scenario, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedPersonalWorkspace } from "./personalFixtures";
import { promptInput } from "./prompt";
import { answering, calledTool } from "./providerRequest";
import { cardReply, noteDone, shownCard } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { pressKey } from "./windowKeys";

const PANEL = "recent-files";
const PROMPT = "hand me the boiler service report";
const TITLE = "The boiler service report is ready";
const FILE = "boiler-service-report.pdf";
const report = readFileSync(resolve("tests/fixtures/pdf/boiler-service-report.pdf"));

function expectPublicFields(items: { task: object }[]) {
  for (const item of items) {
    expect(Object.keys(item).sort()).toEqual([
      "at",
      "availability",
      "id",
      "label",
      "task",
      "viewability",
    ]);
    expect(Object.keys(item.task).sort()).toEqual(["id", "key", "title"]);
  }
}
const reportScenario: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(PROMPT)) return undefined;
    if (!calledTool(body, "bash"))
      return { calls: writeFilesCalls([{ path: `shots/${FILE}`, bytes: report }]) };
    if (shellJobsRunning(body)) return { text: "The report is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: { title: TITLE, body: "<p>The report is ready.</p>", files: [`shots/${FILE}`] },
          },
        ],
      };
    return undefined;
  };

const REVISION_PROMPT = "prepare a revisable service report";
const REVISION_REPLY = "replace the offered report";
const revisedReport = readFileSync(resolve("tests/fixtures/panel-files/outside/note.pdf"));
const revisionScenario: Scenario =
  () =>
  ({ body, latestUserTail, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(REVISION_PROMPT)) return undefined;
    if (latestUserTail.includes(REVISION_REPLY)) {
      if (!calledTool(latestUserTail, "emit_card")) {
        return {
          calls: [
            {
              name: "emit_card",
              args: {
                id: "service-report",
                title: "Revised service report",
                body: "<p>Revised report.</p>",
                files: ["shots/revised-report.pdf"],
                reply: "I replaced the report file on the card.",
                ...answering(latestUserTail),
              },
            },
          ],
        };
      }
      if (!calledTool(latestUserTail, "report"))
        return { threadHeld: [{ name: "report", args: { text: "The revised report is ready." } }] };
      return { text: "Revised report complete." };
    }
    if (!calledTool(body, "bash"))
      return {
        calls: writeFilesCalls([
          { path: `shots/${FILE}`, bytes: report },
          { path: "shots/revised-report.pdf", bytes: revisedReport },
        ]),
      };
    if (shellJobsRunning(body)) return { text: "The reports are being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              id: "service-report",
              title: TITLE,
              body: "<p>Report ready.</p>",
              files: [`shots/${FILE}`],
            },
          },
        ],
      };
    return undefined;
  };

const ARCHIVE = "measurement.zip";
const WITHDRAW_ARCHIVE = "withdraw the measurement archive";
const archive = readFileSync(resolve("tests/fixtures/forge/measurement.zip"));
const archiveScenario: Scenario =
  () =>
  ({ body, latestUserTail, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes("hand me the measurement archive"))
      return undefined;
    if (latestUserTail.includes(WITHDRAW_ARCHIVE)) {
      if (calledTool(latestUserTail, "close_card")) return { text: "The archive was withdrawn." };
      const cardId = latestUserTail.match(/\((card-[\w-]+)\)/)?.[1];
      if (!cardId) throw new Error("The withdrawal reply did not name its card");
      return {
        threadHeld: [
          { name: "close_card", args: { card_id: cardId, reason: "The archive was withdrawn." } },
        ],
      };
    }
    if (!calledTool(body, "bash"))
      return { calls: writeFilesCalls([{ path: `shots/${ARCHIVE}`, bytes: archive }]) };
    if (shellJobsRunning(body)) return { text: "The archive is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: "The measurement archive is ready",
              body: "<p>The archive is ready.</p>",
              files: [`shots/${ARCHIVE}`],
            },
          },
        ],
      };
    return undefined;
  };

// The captain chose a Save-only viewer for files the app cannot display.
async function archiveJourney(checkMacQuarantine: boolean) {
  const userDataDir = scratchDir("infinitary-e2e-panel-archive-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [archiveScenario],
    withMockProvider: true,
  });
  try {
    const { page, app, homeDir } = launched;
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    expect(downloads.startsWith(homeDir)).toBe(true);
    const beforeSave = existsSync(downloads) ? readdirSync(downloads).sort() : [];
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} hand me the measurement archive`);
    await input.press("Enter");
    await expect(cardBody(page, "The measurement archive is ready").locator("body")).toBeVisible();
    const button = body.getByRole("button", { name: new RegExp(ARCHIVE) });
    await expect(button).toBeVisible();
    const row = shownCard(page, "The measurement archive is ready").locator("[data-card-file]");
    const fileId = await row.getAttribute("data-card-file");
    const taskId = fileId && cardFileTask(fileId);
    if (!fileId || !taskId) throw new Error("The offered archive record is missing");
    const kept = join(
      crewmateCardPicturesDir(appPathsFor(userDataDir), taskId),
      cardFileStoredName(fileId),
    );
    await expect(body.locator("[data-fixture-auto]")).toHaveText("refused");
    expect(existsSync(downloads) ? readdirSync(downloads).sort() : []).toEqual(beforeSave);
    const saved = join(downloads, ARCHIVE);
    expect(beforeSave).not.toContain(ARCHIVE);
    await pressKey(button, "Enter");
    const viewer = page.locator("[data-file-viewer]");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("[data-file-viewer-name]")).toHaveText(ARCHIVE);
    await expect(viewer.locator("[data-file-viewer-meta]")).toHaveText(
      fileSizeWords(archive.length),
    );
    await expect(viewer.locator("[data-file-view-frame]")).toHaveCount(0);
    expect(existsSync(downloads) ? readdirSync(downloads).sort() : []).toEqual(beforeSave);
    await pressKey(viewer.locator("[data-file-viewer-save]"), "Enter");
    await expect(viewer.locator("[data-file-viewer-saved]")).toHaveText(
      cardFileSavedWords(ARCHIVE),
    );
    expect(readFileSync(saved)).toEqual(archive);
    if (checkMacQuarantine) {
      const quarantine = execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", saved], {
        encoding: "utf8",
      });
      expect(quarantine).toMatch(/^0081;[0-9a-f]+;Infinitary;/);
    } else if (process.platform === "win32") {
      expect(readFileSync(`${saved}:Zone.Identifier`, "utf8")).toBe(
        "[ZoneTransfer]\r\nZoneId=3\r\n",
      );
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    const corrupt = Buffer.from(archive);
    corrupt[0] = (corrupt[0] ?? 0) ^ 0xff;
    writeFileSync(kept, corrupt);
    await pressKey(button, "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("2");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(viewer).toHaveCount(0);
    unlinkSync(kept);
    await pressKey(button, "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("3");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(viewer).toHaveCount(0);
  } finally {
    await launched.close();
  }
}

test("opens an offered archive without saving until the viewer's Save press", async () => {
  await archiveJourney(false);
});

test("a saved archive carries the Mac quarantine mark", { tag: MAC_ONLY_TAG }, async () => {
  test.skip(process.platform !== "darwin", "macOS quarantine is a Mac-specific file attribute");
  await archiveJourney(true);
});

// A withdrawn offer must no longer save through an already-open Save-only viewer.
test("a withdrawn archive cannot be saved from its open viewer", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-archive-withdrawal-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [archiveScenario],
    withMockProvider: true,
  });
  try {
    const { page, app, homeDir, mockProvider } = launched;
    if (!mockProvider) throw new Error("The disposable provider did not start");
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    expect(downloads.startsWith(homeDir)).toBe(true);
    const before = existsSync(downloads) ? readdirSync(downloads).sort() : [];
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} hand me the measurement archive`);
    await input.press("Enter");
    await expect(cardBody(page, "The measurement archive is ready").locator("body")).toBeVisible();
    const button = body.getByRole("button", { name: new RegExp(ARCHIVE) });
    await expect(button).toBeVisible();
    expect(before).not.toContain(ARCHIVE);
    const viewer = page.locator("[data-file-viewer]");
    await pressKey(button, "Enter");
    await expect(viewer).toBeVisible();
    await pressKey(viewer.locator("[data-file-viewer-save]"), "Enter");
    await expect(viewer.locator("[data-file-viewer-saved]")).toHaveText(
      cardFileSavedWords(ARCHIVE),
    );
    expect(readFileSync(join(downloads, ARCHIVE))).toEqual(archive);
    const afterOfferedSave = readdirSync(downloads).sort();
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    const reply = cardReply(page);
    await reply.field.fill(WITHDRAW_ARCHIVE);
    await reply.send.click();
    await expect.poll(() => mockProvider.heldThreadAnswers(), { timeout: 30_000 }).toBe(1);
    await pressKey(button, "Enter");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("[data-file-view-frame]")).toHaveCount(0);
    mockProvider.releaseThreadAnswer();
    await expect(button).toHaveCount(0, { timeout: 30_000 });
    await pressKey(viewer.locator("[data-file-viewer-save]"), "Enter");
    await expect(viewer.locator("[data-file-viewer-saved]")).toHaveText(
      cardFileNotSavedWords(ARCHIVE),
    );
    expect(readdirSync(downloads).sort()).toEqual(afterOfferedSave);
  } finally {
    await launched.close();
  }
});

// The captain asked for a personal panel to open offered task attachments on a press.
test("a personal panel opens an offered task report without receiving its private file data", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-task-attachments-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [reportScenario],
    withMockProvider: true,
  });
  try {
    const { page, app } = launched;
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${PROMPT}`);
    await input.press("Enter");
    await expect(cardBody(page, TITLE).locator("body")).toBeVisible();
    const button = body.getByRole("button", { name: new RegExp(FILE) });
    await expect(button).toBeVisible();
    const frameName = await panelElement(page, PANEL).getAttribute("name");
    if (!frameName) throw new Error("The attachment panel frame is not named");
    const exposed = await body.locator("[data-fixture-feed]").textContent();
    expectPublicFields(JSON.parse(exposed ?? "[]"));
    expect(exposed).not.toContain(createHash("sha256").update(report).digest("hex"));
    expect(exposed).not.toContain(userDataDir);
    expect(exposed).not.toContain('"path"');
    expect(exposed).not.toContain('"data"');
    await expect(body.locator("[data-fixture-auto]")).toHaveText("refused");
    await expect(page.locator("[data-file-viewer]")).toHaveCount(0);
    await pressKey(body.locator("[data-fixture-invalid]"), "Enter");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(page.locator("[data-file-viewer]")).toHaveCount(0);
    // e2e-frame-actions: native -- Opening an attachment requires a real frame press.
    await button.click();
    const viewer = page.locator("[data-file-viewer]");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("[data-file-viewer-name]")).toHaveText(FILE);
    await expect(viewer.locator("[data-file-viewer-meta]")).toHaveText(/^1 \/ 3\s+\d+%$/);
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }, name) => {
          const window = BrowserWindow.getAllWindows().find((item) =>
            item.webContents.mainFrame.framesInSubtree.some((frame) => frame.name === name),
          );
          if (!window) throw new Error("The attachment panel window is missing");
          return window.webContents.mainFrame.executeJavaScript(
            "document.querySelectorAll('[data-file-viewer]').length",
            false,
          );
        }, frameName),
      )
      .toBe(0);
    await expect
      .poll(() =>
        app.evaluate(async ({ BrowserWindow }, name) => {
          const window = BrowserWindow.getAllWindows().find((item) =>
            item.webContents.mainFrame.framesInSubtree.some((frame) => frame.name === name),
          );
          const frame = window?.webContents.mainFrame.framesInSubtree.find(
            (item) => item.name === name,
          );
          return {
            frame: window?.webContents.focusedFrame?.name === name,
            document: frame ? await frame.executeJavaScript("document.hasFocus()", false) : false,
          };
        }, frameName),
      )
      .toEqual({ frame: true, document: true });
    const activation = await app.evaluate(async ({ BrowserWindow }, name) => {
      const window = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.mainFrame.framesInSubtree.some((frame) => frame.name === name),
      );
      if (!window) throw new Error("The attachment panel window is missing");
      const frame = window.webContents.mainFrame.framesInSubtree.find((item) => item.name === name);
      if (!frame) throw new Error("The attachment panel frame is missing");
      const shell = await window.webContents.mainFrame.executeJavaScript(
        "navigator.userActivation.isActive",
        false,
      );
      const panel = await frame.executeJavaScript(
        "const active = navigator.userActivation.isActive; document.querySelector('[data-fixture-file]').click(); active",
        false,
      );
      return { shell, panel };
    }, frameName);
    expect(activation).toEqual({ shell: false, panel: false });
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("3");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(viewer).toHaveCount(0);
    await pressKey(body.locator("[data-fixture-double-open]"), "Enter");
    await expect(viewer).toBeVisible();
    await expect(body.locator("[data-fixture-double-focus]")).toHaveText("true,true");
    await expect(body.locator("[data-fixture-double]")).toHaveText("true,false");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

// The requested recent-files panel must receive a bounded, newest-first offered feed.
test("the panel receives only the newest fifty offered files and shows five", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-feed-bound-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const db = openDatabase(userDataDir);
  let now = 1_700_000_000_000;
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const cards = new CardService({
    now: () => now,
    tasks,
    cardStore: new CardStore(db),
    syncCaptainGate: () => {},
    closeAnsweredTask: () => false,
    settleFacts: () => undefined,
    followupNotice: () => undefined,
    broadcastCrewCounts: () => {},
    broadcastEvent: () => {},
    broadcastCards: () => {},
    broadcastThread: () => {},
  });
  const hash = createHash("sha256").update(report).digest("hex");
  try {
    for (let n = 1; n <= 52; n++) {
      now += 1_000;
      const taskId = `service-report-${n}`;
      const label = `service-report-${n}.pdf`;
      seedTask(tasks, { id: taskId, title: `Service report ${n}`, status: "idle" });
      const id = cardFileId(taskId, hash);
      const directory = crewmateCardPicturesDir(appPathsFor(userDataDir), taskId);
      mkdirSync(directory, { recursive: true });
      const path = join(directory, cardFileStoredName(id));
      writeFileSync(path, report);
      if (n === 51) unlinkSync(path);
      cards.emitCrewmateCard(
        taskId,
        {
          title: `Service report ${n}`,
          body: "<p>Report attached.</p>",
          actions: [],
          files: [
            {
              id,
              name: label,
              bytes: report.length,
              sha256: hash,
              path,
              ...(n === 52 ? { computer: "disconnected-work-device" } : {}),
            },
          ],
        },
        "model",
      );
      cards.closeOut({ kind: "crewmate", taskId }, "report");
    }
    seedTask(tasks, { id: "hidden-report", title: "Hidden report", status: "idle" });
    const hiddenId = cardFileId("hidden-report", hash);
    const hiddenDir = crewmateCardPicturesDir(appPathsFor(userDataDir), "hidden-report");
    mkdirSync(hiddenDir, { recursive: true });
    const hiddenPath = join(hiddenDir, cardFileStoredName(hiddenId));
    writeFileSync(hiddenPath, report);
    const hiddenCard = cards.emitCrewmateCard(
      "hidden-report",
      {
        title: "Hidden report",
        body: "<p>Not offered.</p>",
        actions: [],
        files: [
          {
            id: hiddenId,
            name: "hidden-report.pdf",
            bytes: report.length,
            sha256: hash,
            path: hiddenPath,
          },
        ],
      },
      "model",
    );
    expect(cards.shown(hiddenCard)?.awaiting).toBe("close-out");
    cards.closeOut({ kind: "crewmate", taskId: "hidden-report" }, "report");
    cards.close(hiddenCard, { kind: "crewmate", taskId: "hidden-report" });
    const handoverSource = join(
      scratchDir("infinitary-e2e-handover-source-"),
      "handover-only-report.pdf",
    );
    writeFileSync(handoverSource, report);
    const handed = await keepHandoverFiles(
      [handoverSource],
      join(appPathsFor(userDataDir).crewmatesDir, "hidden-report", "handover-out"),
    );
    expect(handed).toHaveLength(1);
    const handover = handed[0];
    if (!handover) throw new Error("The handover file was not retained");
    now += 1_000;
    tasks.turns.recordReport("hidden-report", {
      text: `The report is ready.\n\nFiles handed on, kept for steer_crewmate files_from hidden-report: ${handover.file} (${fileSizeWords(handover.size)}).`,
    });
    expect(
      tasks
        .timeline("hidden-report")
        .some((event) => event.kind === "report" && event.text.includes(handover.file)),
    ).toBe(true);
  } finally {
    cards.dispose();
    db.close();
  }
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const body = panelBody(launched.page, PANEL);
    await expect(body.locator("[data-fixture] ")).toBeVisible();
    await expect
      .poll(async () => {
        const json = await body.locator("[data-fixture-feed]").textContent();
        return json ? JSON.parse(json).length : 0;
      })
      .toBe(50);
    const text = (await body.locator("[data-fixture-feed]").textContent()) ?? "";
    const feed = JSON.parse(text) as {
      label: string;
      at: number;
      task: { title: string };
      availability: string;
    }[];
    expectPublicFields(feed);
    expect(feed.map((item) => item.label)).toEqual(
      Array.from({ length: 50 }, (_, i) => `service-report-${52 - i}.pdf`),
    );
    expect(feed.map((item) => item.task.title)).toEqual(
      Array.from({ length: 50 }, (_, i) => `Service report ${52 - i}`),
    );
    expect(
      feed.every(
        (item, i) =>
          item.availability === (i < 2 ? "unavailable" : "available") &&
          (i === 0 || (feed[i - 1]?.at ?? 0) > item.at),
      ),
    ).toBe(true);
    expect(text).not.toContain(userDataDir);
    expect(text).not.toContain(hash);
    expect(text).not.toContain("hidden-report.pdf");
    expect(text).not.toContain("handover-only-report.pdf");
    expect(text).not.toContain("Not offered");
    await expect(body.getByRole("button", { name: /service-report-\d+\.pdf/ })).toHaveCount(5);
    await pressKey(body.getByRole("button", { name: /service-report-52\.pdf/ }), "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("1");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(launched.page.locator("[data-file-viewer]")).toHaveCount(0);
    await pressKey(body.getByRole("button", { name: /service-report-51\.pdf/ }), "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("2");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(launched.page.locator("[data-file-viewer]")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

// Purging task data removes its kept card files and their offers.
test("purging task data removes the offered attachment and refuses its old ID", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-purge-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [reportScenario],
    withMockProvider: true,
  });
  try {
    const { page } = launched;
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${PROMPT}`);
    await input.press("Enter");
    await expect(cardBody(page, TITLE).locator("body")).toBeVisible({ timeout: 30_000 });
    const offered = body.getByRole("button", { name: new RegExp(FILE) });
    await expect(offered).toBeVisible();
    const offeredId = await offered.getAttribute("data-fixture-file");
    if (!offeredId) throw new Error("The offered attachment had no ID");
    await noteDone(page).click();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Purge", exact: true }).click();
    await page.getByRole("button", { name: "Confirm purge" }).click();
    await expect(page.locator('[data-setting="purge-task-data"]')).toContainText("purged", {
      ignoreCase: true,
      timeout: 30_000,
    });
    await page.keyboard.press("Escape");
    await expect(body.getByRole("button", { name: new RegExp(FILE) })).toHaveCount(0);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${PROMPT}`);
    await input.press("Enter");
    await expect(cardBody(page, TITLE).locator("body")).toBeVisible({ timeout: 30_000 });
    await expect(offered).toBeVisible();
    const replacementId = await offered.getAttribute("data-fixture-file");
    if (!replacementId) throw new Error("The replacement attachment had no ID");
    expect(replacementId).not.toBe(offeredId);
    await noteDone(page).click();
    await body.locator("[data-fixture-saved-id]").fill(replacementId);
    await pressKey(body.locator("[data-fixture-saved-open]"), "Enter");
    const viewer = page.locator("[data-file-viewer]");
    await expect(viewer).toBeVisible();
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("true");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await body.locator("[data-fixture-saved-id]").fill(offeredId);
    await pressKey(body.locator("[data-fixture-saved-open]"), "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("2");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(viewer).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

// Only the revision actually offered on the task card belongs in the panel.
test("a held revision stays out and its replaced attachment ID cannot open", async () => {
  const userDataDir = scratchDir("infinitary-e2e-panel-offer-revision-");
  seedPersonalWorkspace(
    userDataDir,
    join(process.cwd(), "tests/fixtures/personal-attachments", PANEL),
    PANEL,
  );
  const launched = await launchApp({
    userDataDir,
    scenarios: [revisionScenario],
    withMockProvider: true,
  });
  try {
    const { page, mockProvider } = launched;
    if (!mockProvider) throw new Error("The disposable provider did not start");
    const body = panelBody(page, PANEL);
    await expect(body.locator("[data-fixture]")).toBeVisible({ timeout: 30_000 });
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${REVISION_PROMPT}`);
    await input.press("Enter");
    await expect(cardBody(page, TITLE).locator("body")).toBeVisible({ timeout: 30_000 });
    await expect(body.getByRole("button", { name: new RegExp(FILE) })).toBeVisible();
    const reply = cardReply(page);
    await reply.field.fill(REVISION_REPLY);
    await reply.send.click();
    await expect.poll(() => mockProvider.heldThreadAnswers(), { timeout: 30_000 }).toBe(1);
    await expect(body.getByRole("button", { name: new RegExp(FILE) })).toBeVisible();
    await expect(body.getByRole("button", { name: /revised-report\.pdf/ })).toHaveCount(0);
    mockProvider.releaseThreadAnswer();
    await expect(body.getByRole("button", { name: /revised-report\.pdf/ })).toBeVisible({
      timeout: 30_000,
    });
    await expect(body.getByRole("button", { name: new RegExp(FILE) })).toHaveCount(0);
    await noteDone(page).click();
    await pressKey(body.locator("[data-fixture-first]"), "Enter");
    await expect(body.locator("[data-fixture-open-attempts]")).toHaveText("1");
    await expect(body.locator("[data-fixture-open-result]")).toHaveText("false");
    await expect(page.locator("[data-file-viewer]")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
