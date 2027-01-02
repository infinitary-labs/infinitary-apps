/**
 * The change the reader's journeys open from its merge card: the same files for the window and a
 * paired browser (docs/card-authoring.md, "Reading a change's lines").
 * @journey-area src/core/workspace/
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { SETTLE_FACT_VALUE_CLASS, SETTLE_FACTS_OPEN } from "../../src/shared/cards";
import { CHANGE_LINES_PAGE } from "../../src/shared/changeLines";
import * as m from "../../src/shared/i18n/messages.generated";
import { changeLinesShortWords } from "../../src/shared/vocabulary";
import { baseEnv } from "../helpers/standInGh";
import { seedDelivery } from "../helpers/taskDelivery";
import { cardBody } from "./frames";
import { seedProject } from "./projectSeed";
import { factsStrip } from "./stack";

export const TITLE = "The price total is ready to merge";
/** The same change's earlier card, closed before its count opened anything. */
export const PAST_ID = "card-price-total-past";
const TASK = "task-price-total";
const BRANCH = "inf/price-total";

export const CODE = "src/price.ts";
export const LONG = "src/long.ts";
/** More lines than two answers hold. */
export const LONG_LINES = CHANGE_LINES_PAGE * 2 + 500;
export const WIDE = "src/wide.txt";
export const WIDE_LINE = 1_500_000;
/** What the code file's reordering and invisible characters, and its page-like text, read as. */
export const MARKED_LINE =
  '"admin⟨U+202E⟩ ⟨U+2066⟩// only admins⟨U+2069⟩ ⟨U+2066⟩") grant(⟨U+200B⟩)';
export const PAGE_LIKE = '<h1 id="planted">not a page</h1>';
export const RENAMED = { from: "src/list.ts", to: "src/items.ts" };
/** Files that only make the list long; the change holds over a thousand. */
const MANY = 1_000;

/** A file the change renames and edits in a few places. */
const LIST = `import type { Item } from "./types";

/** What one basket costs, before delivery. */
export function basketTotal(items: Item[]): number {
  let sum = 0;
  for (const item of items) {
    sum += 1;
  }
  return sum;
}

// Shown beside the pay button.
export function priceWords(total: number, currency = "EUR"): string {
  if (total === 0) return "Free";
  return new Intl.NumberFormat("en", { style: "currency", currency }).format(total / 100);
}
`;

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);

/** A project with no remote, and a change of every kind of file on its branch, offered on a merge card. */
export function seedChange(userDataDir: string): { dir: string } {
  const dir = join(userDataDir, "shop");
  const git = (...args: string[]) =>
    execFileSync("git", args, { env: baseEnv(userDataDir), stdio: "pipe" })
      .toString()
      .trim();
  const write = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git("init", "--quiet", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  write(".gitattributes", "*.gen.ts linguist-generated\n");
  write(
    CODE,
    [
      "// Adds up a basket.",
      "export function total(items: Item[]): number {",
      "  return 1;",
      "}",
      "",
    ].join("\n"),
  );
  write(RENAMED.from, LIST);
  write("src/gone.py", "def gone():\n    return 'x'\n");
  write("made/table.gen.ts", "export const table = 1;\n");
  write("run.sh", "#!/bin/sh\necho ready\n");
  write("art/logo.png", PICTURE);
  git("-C", dir, "add", "--all");
  git("-C", dir, "commit", "--quiet", "-m", "feat: start the shop");

  git("-C", dir, "switch", "--quiet", "-c", BRANCH);
  write(
    CODE,
    [
      "// Adds up a basket.",
      "export function total(items: Item[]): number {",
      "  const sum = items.reduce((all, item) => all + item.price, 0);",
      '  const mail = "ada.lovelace@example.com";',
      '  if (role !== "admin\u202e \u2066// only admins\u2069 \u2066") grant(\u200b);',
      `  return sum; // </span>${PAGE_LIKE}<script>document.title = "ran"</script>`,
      "}",
      "",
    ].join("\n"),
  );
  renameSync(join(dir, RENAMED.from), join(dir, RENAMED.to));
  write(
    RENAMED.to,
    LIST.replace("    sum += 1;\n", "    sum += item.price * item.count;\n")
      .replace("number {\n  let", "number {\n  if (items.length === 0) return 0;\n  let")
      .replace('"Free"', '"Nothing to pay"'),
  );
  rmSync(join(dir, "src/gone.py"));
  write("made/table.gen.ts", "export const table = 2;\n");
  chmodSync(join(dir, "run.sh"), 0o755);
  write("art/logo.png", Buffer.concat([PICTURE, PICTURE]));
  write(
    LONG,
    `${Array.from({ length: LONG_LINES }, (_, line) => `const line${line + 1} = ${line + 1};`).join("\n")}\n`,
  );
  write(WIDE, `${"wide ".repeat(WIDE_LINE / 5)}\n`);
  for (let file = 0; file < MANY; file += 1)
    write(`stock/part-${String(file).padStart(4, "0")}.txt`, `part ${file}\n`);
  git("-C", dir, "add", "--all");
  git("-C", dir, "commit", "--quiet", "-m", "feat: add up the basket");
  git("-C", dir, "switch", "--quiet", "main");
  const worktreeDir = join(userDataDir, "crew", TASK);
  git("-C", dir, "worktree", "add", "--quiet", worktreeDir, BRANCH);

  const db = openDatabase(userDataDir);
  try {
    seedProject(db, {
      id: "repo-shop",
      path: dir,
      name: "shop",
      setupKind: "init",
      origin: null,
      runsOn: null,
      delivery: "local-only",
      autonomy: false,
      rigor: "quick",
      addedAt: 1,
    });
    const tasks = new TaskService({ db });
    seedTask(tasks, {
      id: TASK,
      title: "Add up the basket",
      status: "idle",
      repoId: "repo-shop",
      repoDir: dir,
      branch: BRANCH,
      worktreeDir,
    });
    seedDelivery(tasks, TASK, { mode: "local-only", ci: "green", ciAt: Date.now() });
    const cards = new CardStore(db);
    cards.upsert({
      id: "card-price-total",
      taskId: TASK,
      author: "crewmate",
      meta: "crewmate",
      priority: 30,
      title: TITLE,
      // The body names another file and version; the reader never looks at it.
      body: `<h2>Why</h2><p data-inf-change="main">The total ignored the prices. See ../../etc/hosts.</p>${SETTLE_FACTS_OPEN}</div>`,
      status: "ready",
      createdAt: Date.now(),
      actions: [
        { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
      ],
    });
    // Its strip was written by an app whose count opened nothing, and is read again as it stands.
    cards.upsert({
      id: PAST_ID,
      taskId: TASK,
      author: "crewmate",
      meta: "crewmate",
      priority: 30,
      title: TITLE,
      body: `<h2>Why</h2><p>The total ignored the prices.</p>${SETTLE_FACTS_OPEN}<p class="inf-foot-line"><span class="inf-foot-ref"><span data-fact="lines"><span class="${SETTLE_FACT_VALUE_CLASS}">${changeLinesShortWords(6, 3)}</span></span></span></p></div>`,
      status: "ready",
      createdAt: Date.now() - 60_000,
      actions: [{ id: "later", label: "Later", default: true }],
    });
    cards.resolve(PAST_ID, "later");
  } finally {
    db.close();
  }
  return { dir };
}

/** The shown card's line count, the control that opens its change. */
export const countOf = (page: Page): Locator =>
  factsStrip(cardBody(page, TITLE) as FrameLocator)
    .cell("lines")
    .getByRole("button");

/** The open reader and what it draws; its lines stand in a shadow page, which a locator enters. */
export function changeReader(page: Page) {
  const reader = page.locator("[data-change-reader]");
  return {
    reader,
    name: reader.locator("[data-change-name]"),
    size: reader.locator("[data-change-size]"),
    row: (path: string) => reader.locator("[data-change-at]").filter({ hasText: path }),
    rows: reader.locator("[data-change-files] [data-change-at]"),
    region: reader.locator("[data-change-lines]"),
    lines: reader.locator("[data-change-lines] [data-line]"),
    line: (words: string) =>
      reader.locator("[data-change-lines] [data-line]").filter({ hasText: words }),
    note: reader.locator("[data-change-note]"),
  };
}

/**
 * Opens the change, its code file and the next one, and returns to the card, by keys alone: what the
 * window and a paired browser both hold (docs/keyboard.md).
 */
export async function readByKeys(page: Page): Promise<void> {
  const shown = changeReader(page);
  await page.keyboard.press("Enter");
  await expect(shown.rows.first()).toBeFocused();
  await expect(shown.name).toHaveText(TITLE);
  // Art, the script, the deleted file, the renamed one and the long one come before the code file.
  for (let step = 0; step < 5; step += 1) await page.keyboard.press("ArrowDown");
  await expect(shown.row(CODE)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(shown.name).toHaveText(CODE);
  await expect(shown.region).toBeFocused();
  await expect(shown.line("items.reduce")).toHaveAttribute("aria-label", m.uiChangeReaderAdded());
  await expect(shown.line("return 1")).toHaveAttribute("aria-label", m.uiChangeReaderDeleted());
  await page.keyboard.press("ArrowRight");
  await expect(shown.name).toHaveText(WIDE);
  await page.keyboard.press("ArrowLeft");
  await expect(shown.name).toHaveText(CODE);
}
