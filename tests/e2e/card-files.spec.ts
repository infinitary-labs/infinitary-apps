import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { downloadsFolderName } from "../../src/core/files/downloadsSave";
import { TaskStore } from "../../src/core/storage/taskRecords";
import {
  CARD_FILE_WORDS,
  cardFileInFolderWords,
  cardFileMissingWords,
  cardFileOpenNamedWords,
  cardFileRevealedWords,
  cardFileSavedHereWords,
  cardFileSavedWords,
  cardFileSaveNamedWords,
  cardFilesMoreWords,
  cardFilesSavedAllWords,
} from "../../src/renderer/src/cards/cardFileWords";
import { fileSizeWords } from "../../src/shared/attachments";
import { cardFileTask } from "../../src/shared/cardFiles";
import { cardBody } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  CARD_FILE_LETTER,
  CARD_FILES_LONG_PROMPT_MARKER,
  CARD_FILES_LONG_TITLE,
  CARD_FILES_PACK,
  CARD_FILES_PACK_PROMPT_MARKER,
  CARD_FILES_PACK_TITLE,
  CARD_FILES_PROMPT_MARKER,
  CARD_FILES_SIXTEEN,
  CARD_FILES_SIXTEEN_PROMPT_MARKER,
  CARD_FILES_SIXTEEN_TITLE,
  CARD_FILES_TITLE,
  cardFiles,
  cardFilesLong,
  cardFilesPack,
  cardFilesSixteen,
} from "./scenarios/cardFiles";
import { crewCardReady, putAwayAndRestore, showCard, shownCard } from "./stack";
import { focusOn, pressKey } from "./windowKeys";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** Stand in only for the system's last step: the host still resolves and checks the saved path. */
const recordOpens = (launched: LaunchedApp, fail = false) =>
  launched.app.evaluate(({ shell }, fail) => {
    const paths: string[] = [];
    Reflect.set(globalThis, "cardFileOpens", paths);
    shell.openPath = async (path) => {
      paths.push(path);
      return fail ? "No associated app" : "";
    };
    shell.showItemInFolder = (path) => paths.push(`reveal:${path}`);
  }, fail);

const opens = (launched: LaunchedApp) =>
  launched.app.evaluate((): string[] => Reflect.get(globalThis, "cardFileOpens"));

/**
 * INF-3757, direction C, under the captain's condition: "the file content
 * should not physically get attached to the card. data transfer should only
 * happen when user click". A crewmate puts a letter on its card's files; the
 * card shows a row with Save, and nothing reaches Downloads until the
 * captain presses Save by keys, when the letter lands whole in Downloads on
 * this computer.
 */
test("saves a crewmate's card file into this computer's Downloads by keys, only on Save", async () => {
  const launched = await launchApp({
    scenarios: [cardFiles, cardFilesPack],
    withMockProvider: true,
  });
  let restarted: LaunchedApp | undefined;
  try {
    const { app, page, homeDir, userDataDir } = launched;
    await recordOpens(launched);
    // This computer's Downloads, as the window's own process saves into it, inside the scratch home.
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    expect(downloads.startsWith(homeDir), downloads).toBe(true);
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_TITLE);
    await expect(cardBody(page, CARD_FILES_TITLE).locator("body")).toBeVisible();

    const row = shownCard(page, CARD_FILES_TITLE).locator("[data-card-file]");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-card-file-state", "idle");
    await expect(row.getByText(CARD_FILE_LETTER.name, { exact: true })).toBeVisible();
    await expect(row).toContainText(fileSizeWords(CARD_FILE_LETTER.bytes.length));
    // The card holds the reference; the copy is kept with the task's card copies, and nothing moved yet.
    const fileId = await row.getAttribute("data-card-file");
    const kept = readdirSync(join(userDataDir, "crewmates")).map((task) =>
      join(userDataDir, "crewmates", task, "cards", `${fileId}.file`),
    );
    expect(kept.filter((path) => existsSync(path))).toHaveLength(1);
    expect(existsSync(join(downloads, CARD_FILE_LETTER.name))).toBe(false);

    const save = row.getByRole("button");
    await pressKey(save, "Enter");
    await expect(row).toHaveAttribute("data-card-file-state", "saved");
    await expect(row).toContainText(cardFileSavedWords(CARD_FILE_LETTER.name));
    await expect(save).toHaveText(CARD_FILE_WORDS.open);
    await expect(save).toBeFocused();
    const saved = join(downloads, CARD_FILE_LETTER.name);
    expect(sha256(readFileSync(saved))).toBe(sha256(CARD_FILE_LETTER.bytes));
    // No part file is left beside it. (A Linux home with no Downloads folder saves into the home itself.)
    expect(readdirSync(downloads).filter((name) => name.includes(CARD_FILE_LETTER.name))).toEqual([
      CARD_FILE_LETTER.name,
    ]);
    // e2e-fixture: mutation -- the captain edits the file downloaded through the real Save button.
    writeFileSync(saved, "Updated wording for the landlord.");
    const target = realpathSync(saved);
    await pressKey(save, "Enter");
    await expect.poll(() => opens(launched)).toEqual([target]);
    expect(readFileSync(saved, "utf8")).toBe("Updated wording for the landlord.");

    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_PACK_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_PACK_TITLE);
    await showCard(page, CARD_FILES_PACK_TITLE);
    await expect(row).toBeHidden();
    await showCard(page, CARD_FILES_TITLE);
    await expect(save).toHaveText(CARD_FILE_WORDS.open);
    await putAwayAndRestore(page, CARD_FILES_TITLE);
    await expect(save).toHaveText(CARD_FILE_WORDS.open);

    await launched.close();
    restarted = await launchApp({ userDataDir, homeDir, withMockProvider: true });
    const again = restarted;
    await recordOpens(again, true);
    await showCard(again.page, CARD_FILES_TITLE);
    const restored = shownCard(again.page, CARD_FILES_TITLE).locator("[data-card-file]");
    const open = restored.getByRole("button", { name: CARD_FILE_WORDS.open, exact: true });
    await pressKey(open, "Enter");
    await expect(restored).toContainText(cardFileRevealedWords(CARD_FILE_LETTER.name));
    await expect.poll(() => opens(again)).toEqual([target, `reveal:${target}`]);

    // e2e-fixture: mutation -- the captain deletes the downloaded file outside the app.
    unlinkSync(saved);
    await pressKey(open, "Enter");
    await expect(restored.getByRole("button")).toHaveText(CARD_FILE_WORDS.save);
    await expect(restored).toContainText(cardFileMissingWords(CARD_FILE_LETTER.name));
    expect(await opens(again)).toEqual([target, `reveal:${target}`]);
  } finally {
    await restarted?.close();
    await launched.close();
  }
});

/**
 * INF-4427, the captain under a card whose file rows squeezed its words:
 * "we need to cap how many rows these saved files can have", with the
 * picks three rows then a row for the rest, and Save all "in one new folder
 * in Downloads, named for the task". A crewmate hands five files; the card
 * shows the first three and a counting row, and Save all by keys lands all
 * five whole in one new folder named for the task's title.
 */
test("saves every file of a folded card into one new Downloads folder named for the task, by keys", async () => {
  const launched = await launchApp({ scenarios: [cardFilesPack], withMockProvider: true });
  try {
    const { app, page, userDataDir } = launched;
    await recordOpens(launched);
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_PACK_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_PACK_TITLE);
    await expect(cardBody(page, CARD_FILES_PACK_TITLE).locator("body")).toBeVisible();

    const card = shownCard(page, CARD_FILES_PACK_TITLE);
    const rows = card.locator("[data-card-file]");
    await expect(rows).toHaveCount(3);
    for (const [at, file] of CARD_FILES_PACK.slice(0, 3).entries())
      await expect(rows.nth(at).getByText(file.name, { exact: true })).toBeVisible();
    const count = card.locator("[data-card-files-count]");
    await expect(count).toContainText(cardFilesMoreWords(2));
    const before = new Set(existsSync(downloads) ? readdirSync(downloads) : []);

    // The card's head names its task once the board is read; Save all names the folder from it.
    await expect(card.locator("[data-card-key]")).toBeVisible();
    const saveAll = count.getByRole("button", { name: CARD_FILE_WORDS.saveAll, exact: true });
    await focusOn(saveAll, { focusVisible: true });
    await pressKey(saveAll, "Enter");
    await expect(count).toHaveAttribute("data-card-files-save-state", "saved");

    const taskId = cardFileTask((await rows.first().getAttribute("data-card-file")) ?? "");
    const taskTitle = readSavedData(
      userDataDir,
      (db) => new TaskStore(db).get(taskId ?? "")?.title,
    );
    expect(taskTitle).toBeTruthy();
    const named = downloadsFolderName(taskTitle ?? "");
    const made = readdirSync(downloads).filter((name) => !before.has(name));
    expect(made).toEqual([named]);
    await expect(count).toContainText(cardFilesSavedAllWords(named));
    const folder = join(downloads, named);
    const openFolder = count.getByRole("button", { name: CARD_FILE_WORDS.openFolder });
    await expect(openFolder).toBeFocused();
    await pressKey(openFolder, "Enter");
    await expect.poll(() => opens(launched)).toEqual([realpathSync(folder)]);
    await pressKey(count.getByRole("button", { name: CARD_FILE_WORDS.showAll }), "Enter");
    await expect(rows.getByRole("button", { name: CARD_FILE_WORDS.open, exact: true })).toHaveCount(
      CARD_FILES_PACK.length,
    );
    for (const row of await rows.all())
      await expect(row).toContainText(cardFileInFolderWords(named));
    expect(readdirSync(folder).sort()).toEqual(CARD_FILES_PACK.map((file) => file.name).sort());
    for (const file of CARD_FILES_PACK)
      expect(sha256(readFileSync(join(folder, file.name)))).toBe(sha256(file.bytes));
  } finally {
    await launched.close();
  }
});

/**
 * INF-9315 part 1: after closing a card with files, opening it again as a past
 * card still draws its file rows (folding at five with Show all and Save all),
 * and bytes move to Downloads only on Save / Save all through `inf:cards:file`.
 */
test("saves and opens files from a closed past card by keys", async () => {
  const launched = await launchApp({ scenarios: [cardFilesPack], withMockProvider: true });
  try {
    const { app, page, userDataDir } = launched;
    await recordOpens(launched);
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_PACK_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_PACK_TITLE);
    await expect(cardBody(page, CARD_FILES_PACK_TITLE).locator("body")).toBeVisible();

    const card = shownCard(page, CARD_FILES_PACK_TITLE);
    await expect(card.locator("[data-card-key]")).toBeVisible();
    const cardId = await page.evaluate(
      (title) =>
        window.infinitary.cards.list().then((list) => list.find((c) => c.title === title)?.id),
      CARD_FILES_PACK_TITLE,
    );
    expect(cardId).toBeTruthy();

    // Close the note without saving anything; nothing has moved to Downloads.
    await card.getByRole("button", { name: /^(Done|Got it)$/ }).click();
    await expect(card).toHaveCount(0);
    const before = new Set(existsSync(downloads) ? readdirSync(downloads) : []);
    expect(existsSync(join(downloads, CARD_FILE_LETTER.name))).toBe(false);

    // Reopen as a past card and verify folded rows, Save -> Open, and Save all.
    await page.evaluate((id) => window.infinitary.cards.showPast(id), cardId as string);
    await expect(page.locator(`[data-past-card="${cardId}"]`)).toBeVisible();
    const pastCard = page.locator("[data-past-strip]").locator("xpath=../..");
    const rows = pastCard.locator("[data-card-file]");
    await expect(rows).toHaveCount(3);
    const firstRow = rows.first();
    const save = firstRow.getByRole("button");
    await expect(save).toHaveText(CARD_FILE_WORDS.save);
    await pressKey(save, "Enter");
    await expect(firstRow).toHaveAttribute("data-card-file-state", "saved");
    await expect(save).toHaveText(CARD_FILE_WORDS.open);
    const saved = join(downloads, CARD_FILE_LETTER.name);
    expect(sha256(readFileSync(saved))).toBe(sha256(CARD_FILE_LETTER.bytes));
    await pressKey(save, "Enter");
    await expect.poll(() => opens(launched)).toEqual([realpathSync(saved)]);

    const count = pastCard.locator("[data-card-files-count]");
    await expect(count).toContainText(cardFilesMoreWords(2));
    const saveAll = count.getByRole("button", { name: CARD_FILE_WORDS.saveAll, exact: true });
    await focusOn(saveAll, { focusVisible: true });
    await pressKey(saveAll, "Enter");
    await expect(count).toHaveAttribute("data-card-files-save-state", "saved");

    const taskId = cardFileTask((await firstRow.getAttribute("data-card-file")) ?? "");
    const taskTitle = readSavedData(
      userDataDir,
      (db) => new TaskStore(db).get(taskId ?? "")?.title,
    );
    const named = downloadsFolderName(taskTitle ?? "");
    const folder = join(downloads, named);
    expect(
      readdirSync(downloads).filter((name) => !before.has(name) && name !== CARD_FILE_LETTER.name),
    ).toEqual([named]);
    expect(readdirSync(folder).sort()).toEqual(CARD_FILES_PACK.map((file) => file.name).sort());
  } finally {
    await launched.close();
  }
});

/**
 * #3361: a long card's words scroll, so its files fold into the named row,
 * where each file's name is its own Save. Pressing one file's Save saves that
 * file alone into Downloads, then its Open opens it.
 */
test("on a long card, one file's own Save saves that file alone into Downloads and opens it, by keys", async () => {
  const launched = await launchApp({ scenarios: [cardFilesLong], withMockProvider: true });
  try {
    const { app, page } = launched;
    await recordOpens(launched);
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_LONG_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_LONG_TITLE);
    const card = shownCard(page, CARD_FILES_LONG_TITLE);
    await expect(card.locator('[data-card-files="named"]')).toBeVisible();
    const before = new Set(existsSync(downloads) ? readdirSync(downloads) : []);

    const [letter] = CARD_FILES_PACK;
    // The button's name turns to Open once saved, so it is found by its file's id on the row.
    const save = card.locator("[data-card-files-name]").first();
    await expect(save).toHaveAccessibleName(cardFileSaveNamedWords(letter.name));
    await focusOn(save, { focusVisible: true });
    await pressKey(save, "Enter");
    await expect(save).toHaveAttribute("data-card-file-state", "saved");
    // The row reads the saved line where the count was, ahead of the names.
    const countLine = card.locator("[data-card-files-count-line]");
    await expect
      .poll(async () =>
        ((await countLine.textContent()) ?? "").trimStart().startsWith(cardFileSavedHereWords()),
      )
      .toBe(true);
    const made = readdirSync(downloads).filter((name) => !before.has(name));
    expect(made).toEqual([letter.name]);
    expect(sha256(readFileSync(join(downloads, letter.name)))).toBe(sha256(letter.bytes));

    const open = card.getByRole("button", {
      name: cardFileOpenNamedWords(letter.name),
      exact: true,
    });
    await pressKey(open, "Enter");
    await expect.poll(() => opens(launched)).toEqual([realpathSync(join(downloads, letter.name))]);
  } finally {
    await launched.close();
  }
});

/**
 * #3361: on the named row, Save all still saves every file into one new
 * folder in Downloads named for the task, while each file keeps its own Save.
 */
test("on a long card, Save all beside each file's own Save saves every file into one new folder, by keys", async () => {
  const launched = await launchApp({ scenarios: [cardFilesLong], withMockProvider: true });
  try {
    const { app, page, userDataDir } = launched;
    await recordOpens(launched);
    const downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_LONG_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_LONG_TITLE);
    const card = shownCard(page, CARD_FILES_LONG_TITLE);
    await expect(card.locator('[data-card-files="named"]')).toBeVisible();
    const named = card.locator("[data-card-files-name]");
    await expect(named).toHaveCount(CARD_FILES_PACK.length);
    const before = new Set(existsSync(downloads) ? readdirSync(downloads) : []);

    const count = card.locator("[data-card-files-count]");
    await expect(card.locator("[data-card-key]")).toBeVisible();
    const saveAll = count.getByRole("button", { name: CARD_FILE_WORDS.saveAll, exact: true });
    await focusOn(saveAll, { focusVisible: true });
    await pressKey(saveAll, "Enter");
    await expect(count).toHaveAttribute("data-card-files-save-state", "saved");

    const taskId = cardFileTask((await named.first().getAttribute("data-card-files-name")) ?? "");
    const taskTitle = readSavedData(
      userDataDir,
      (db) => new TaskStore(db).get(taskId ?? "")?.title,
    );
    const folderName = downloadsFolderName(taskTitle ?? "");
    const made = readdirSync(downloads).filter((name) => !before.has(name));
    expect(made).toEqual([folderName]);
    const folder = join(downloads, folderName);
    expect(readdirSync(folder).sort()).toEqual(CARD_FILES_PACK.map((file) => file.name).sort());
    for (const file of CARD_FILES_PACK)
      expect(sha256(readFileSync(join(folder, file.name)))).toBe(sha256(file.bytes));
  } finally {
    await launched.close();
  }
});

/**
 * #3361: sixteen files on a long card clip their names on the named row, so
 * the Saves the row clips leave Tab order, and its title lists every name.
 */
test("on a long card whose sixteen names clip, the clipped Saves leave Tab order and the title lists every name", async () => {
  const launched = await launchApp({ scenarios: [cardFilesSixteen], withMockProvider: true });
  try {
    const { page } = launched;
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_SIXTEEN_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_SIXTEEN_TITLE);
    const card = shownCard(page, CARD_FILES_SIXTEEN_TITLE);
    await expect(card.locator('[data-card-files="named"]')).toBeVisible();
    const named = card.locator("[data-card-files-name]");
    await expect(named).toHaveCount(CARD_FILES_SIXTEEN.length);
    await expect
      .poll(async () => {
        const tabs = await named.evaluateAll((saves) =>
          saves.map((save) => (save as HTMLElement).tabIndex),
        );
        return tabs.filter((tab) => tab === -1).length;
      })
      .toBeGreaterThan(0);
    const line = card.locator("[data-card-files-count-line]");
    await expect(line).toHaveAttribute("title", new RegExp(CARD_FILES_SIXTEEN.at(-1)?.name ?? ""));
    // Show all and Save all sit beside the clipped Saves and stay Tab stops.
    const count = card.locator("[data-card-files-count]");
    for (const name of [CARD_FILE_WORDS.showAll, CARD_FILE_WORDS.saveAll]) {
      const control = count.getByRole("button", { name, exact: true });
      await expect(control).toBeVisible();
      expect(await control.evaluate((el) => (el as HTMLElement).tabIndex)).not.toBe(-1);
    }
  } finally {
    await launched.close();
  }
});

/**
 * #3361: a file Save the desktop app refuses says why on its own button, and
 * the file is not in Downloads. The Downloads folder is made read-only for the run.
 */
test("on a long card, a file Save refused by the desktop app says so on its button and saves nothing", async () => {
  const launched = await launchApp({ scenarios: [cardFilesLong], withMockProvider: true });
  let downloads = "";
  try {
    const { app, page } = launched;
    await recordOpens(launched);
    downloads = await app.evaluate(({ app: electron }) => electron.getPath("downloads"));
    const input = promptInput(page);
    await input.fill(`${SPAWN_PROMPT_MARKER} ${CARD_FILES_LONG_PROMPT_MARKER}`);
    await input.press("Enter");
    await crewCardReady(page, CARD_FILES_LONG_TITLE);
    const card = shownCard(page, CARD_FILES_LONG_TITLE);
    await expect(card.locator('[data-card-files="named"]')).toBeVisible();
    const [letter] = CARD_FILES_PACK;
    const save = card.getByRole("button", {
      name: cardFileSaveNamedWords(letter.name),
      exact: true,
    });
    // The first Save creates Downloads, so a fresh home has no folder to make read-only yet.
    mkdirSync(downloads, { recursive: true });
    chmodSync(downloads, 0o555);
    await focusOn(save, { focusVisible: true });
    await pressKey(save, "Enter");
    await expect(save).toHaveAttribute("data-card-file-state", "refused");
    // The reason stands in the count's place, ahead of the names, and the refused button carries it as its note.
    const reason = (await save.getAttribute("aria-description")) ?? "";
    expect(reason).not.toBe("");
    const countLine = card.locator("[data-card-files-count-line]");
    await expect
      .poll(async () => ((await countLine.textContent()) ?? "").trimStart().startsWith(reason))
      .toBe(true);
    expect(readdirSync(downloads)).not.toContain(letter.name);
  } finally {
    if (downloads) chmodSync(downloads, 0o755);
    await launched.close();
  }
});
