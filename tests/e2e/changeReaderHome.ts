/**
 * The change the reader's journeys open from its merge card: the same files for the window and a
 * paired browser (docs/card-authoring.md, "Reading a change's lines").
 * @journey-area src/core/workspace/
 */
import { join } from "node:path";
import { expect, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { SETTLE_FACT_VALUE_CLASS, SETTLE_FACTS_OPEN } from "../../src/shared/cards";
import * as m from "../../src/shared/i18n/messages.generated";
import { changeLinesShortWords } from "../../src/shared/vocabulary";
import { CHANGE_BRANCH, CODE, makeChange, WIDE } from "../helpers/changeToRead";
import { seedDelivery } from "../helpers/taskDelivery";
import { cardBody } from "./frames";
import { seedProject } from "./projectSeed";
import { factsStrip } from "./stack";

export const TITLE = "The price total is ready to merge";
/** The same change's earlier card, closed before its count opened anything. */
export const PAST_ID = "card-price-total-past";
const TASK = "task-price-total";

export {
  CODE,
  LONG,
  LONG_LINES,
  MARKED_LINE,
  PAGE_LIKE,
  RENAMED,
  WIDE,
  WIDE_LINE,
} from "../helpers/changeToRead";

/** A project with no remote, and a change of every kind of file on its branch, offered on a merge card. */
export function seedChange(userDataDir: string): { dir: string } {
  const worktreeDir = join(userDataDir, "crew", TASK);
  const { dir } = makeChange(userDataDir, worktreeDir);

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
      branch: CHANGE_BRANCH,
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
