import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CHANGE_LINE_LENGTH, CHANGE_LINES_PAGE } from "../../src/shared/changeLines";
import { BUILT_IN_THEME_IDS, builtInTheme, CHANGED_TINT } from "../../src/shared/colorThemes";
import * as m from "../../src/shared/i18n/messages.generated";
import { readChangeLook } from "../helpers/changedLineLook";
import { scratchDir } from "../helpers/scratchDirs";
import { baseEnv } from "../helpers/standInGh";
import {
  CODE,
  changeReader,
  countOf,
  LONG,
  LONG_LINES,
  MARKED_LINE,
  PAGE_LIKE,
  PAST_ID,
  RENAMED,
  readByKeys,
  seedChange,
  TITLE,
  WIDE,
  WIDE_LINE,
} from "./changeReaderHome";
import { bodyIn } from "./frames";
import { launchApp } from "./launch";
import { showCard } from "./stack";
import { focusOn, untilFocused } from "./windowKeys";

// Intent: the approved plan for reading a change from its merge card (outside issue #2759): the
// line count opens the change's files, then a file's lines, by keys alone, in the app's own fonts
// and colors in every theme, from a project with no remote and with nothing fetched.
// Data: a disposable local project whose change holds over a thousand files, one of 4,500 lines,
// one line of 1.5 million characters and code with hidden and page-like characters.
// Completion: each answer below is read from the drawn window.
// Prerequisites: Electron and the built renderer; no account or network.

/** Every git the app started, as git's own trace names it: each one's words after `git`. */
const gitsIn = (trace: string): string[][] =>
  readFileSync(trace, "utf8")
    .split("\n")
    .filter((line) => line.includes('"event":"start"'))
    .map((line) => (JSON.parse(line) as { argv: string[] }).argv.slice(1));

test("a merge card's line count opens its change's files and lines, in the app's own look", async () => {
  test.setTimeout(3 * 60_000);
  const userDataDir = scratchDir("infinitary-change-reader-");
  const { dir } = seedChange(userDataDir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { env: baseEnv(userDataDir), stdio: "pipe" })
      .toString()
      .trim();
  const trace = join(userDataDir, "git-trace.jsonl");
  const { page, close } = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { GIT_TRACE2_EVENT: trace },
  });
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  const shown = changeReader(page);
  try {
    await showCard(page, TITLE);
    const count = countOf(page);
    await expect(count).toBeVisible({ timeout: 30_000 });

    await test.step("by keys alone: the count, a file, its neighbors, and back to the count", async () => {
      await focusOn(count);
      await readByKeys(page);
      await page.keyboard.press("Escape");
      await expect(shown.reader).toHaveCount(0);
      await untilFocused(count);
    });

    await test.step("the files add up to the count, and each says what changed", async () => {
      await page.keyboard.press("Enter");
      await expect(shown.rows.first()).toBeVisible();
      const [, added, deleted] =
        /(\d+) insertion.*?(\d+) deletion/
          .exec(git("diff", "--shortstat", "main", "inf/price-total"))
          ?.map((each) => Number(each).toLocaleString("en-US")) ?? [];
      await expect(shown.size).toContainText(`+${added}`);
      await expect(shown.size).toContainText(`−${deleted}`);
      await expect(shown.row("art/logo.png")).toContainText(m.uiChangeReaderKindPictureChanged());
      await expect(shown.row("run.sh")).toContainText(m.uiChangeReaderRuns());
      await expect(shown.row(RENAMED.to)).toContainText(
        m.uiChangeReaderRenamed({ path: RENAMED.from }),
      );
      await expect(shown.row("src/gone.py")).toContainText(m.uiChangeReaderKindTextDeleted());
      await expect(shown.rows).toHaveCount(1_007);
      await shown.row("part-0999.txt").scrollIntoViewIfNeeded();
      await expect(shown.row("part-0999.txt")).toBeInViewport();
    });

    await test.step("hidden characters are marks, and page-like text stays text", async () => {
      await shown.row(CODE).click();
      await expect(shown.line("only admins")).toContainText(MARKED_LINE);
      await expect(shown.line("not a page")).toContainText(PAGE_LIKE);
      await expect(shown.reader.locator("#planted")).toHaveCount(0);
      expect(await page.title()).not.toBe("ran");
    });

    await test.step("every theme draws it in its own tokens, switched while it is open", async () => {
      for (const [theme, colorTheme] of [
        ["light", undefined],
        // Each on the base it is made for, where alone it shows.
        ...BUILT_IN_THEME_IDS.map((id) => [builtInTheme(id).base, id] as const),
        ["dark", undefined],
      ] as const) {
        await page.evaluate(
          async (want) => {
            const { colorTheme: _, ...saved } = await window.infinitary.settings.getAppearance();
            await window.infinitary.settings.setAppearance({ ...saved, ...want });
          },
          { theme, ...(colorTheme ? { colorTheme } : {}) },
        );
        await expect
          .poll(() => page.evaluate(() => document.body.dataset.colorTheme))
          .toBe(colorTheme);
        const look = () => page.evaluate(readChangeLook, CHANGED_TINT);
        await expect
          .poll(async () => {
            const { drawn, own } = await look();
            return Object.keys(own).flatMap((part) =>
              drawn[part] === own[part] ? [] : [`${part}: ${drawn[part]}, not ${own[part]}`],
            );
          })
          .toEqual([]);
        // What the design skill promises of code, read off the screen.
        const { least, read } = await look();
        expect(least, colorTheme ?? theme).toBeGreaterThanOrEqual(4.5);
        expect(read.words, "words marked as changed").toBeGreaterThan(0);
        await test.info().attach(`lines-${colorTheme ?? theme}`, {
          body: await page.screenshot(),
          contentType: "image/png",
        });
      }
    });

    await test.step("a long file comes a page at a time, and a long line is cut", async () => {
      await page.keyboard.press("ArrowLeft");
      await expect(shown.name).toHaveText(LONG);
      await expect(shown.lines).toHaveCount(CHANGE_LINES_PAGE);
      const more = shown.reader.getByRole("button", { name: m.uiChangeReaderShowMore() });
      await more.click();
      await expect(shown.lines).toHaveCount(CHANGE_LINES_PAGE * 2);
      await more.click();
      await expect(shown.lines).toHaveCount(LONG_LINES);
      await expect(more).toHaveCount(0);
      await shown.line(`line${LONG_LINES} =`).scrollIntoViewIfNeeded();
      await expect(shown.line(`line${LONG_LINES} =`)).toBeInViewport();
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect(shown.name).toHaveText(WIDE);
      await expect(shown.note).toContainText(
        (WIDE_LINE - CHANGE_LINE_LENGTH).toLocaleString("en-US"),
      );
    });

    await test.step("a past card's count opens the change too, and takes focus back", async () => {
      await page.keyboard.press("Escape");
      await expect(shown.reader).toHaveCount(0);
      await page.evaluate((id) => window.infinitary.cards.showPast(id), PAST_ID);
      const past = bodyIn(page.locator(`[data-past-card="${PAST_ID}"]`))
        .locator('[data-fact="lines"]')
        .getByRole("button");
      await expect(past).toBeEnabled();
      await focusOn(past);
      await page.keyboard.press("Enter");
      await expect(shown.row(CODE)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(shown.reader).toHaveCount(0);
      await untilFocused(past);
    });

    // Nothing above left the computer: the window asked only for its own files, and git only for what is here.
    expect(asked.filter((url) => /^(?:https?|wss?):/.test(url))).toEqual([]);
    const gits = gitsIn(trace);
    expect(gits.filter((words) => words.includes("diff")).length).toBeGreaterThan(0);
    const outward = ["fetch", "push", "pull", "clone", "ls-remote"];
    expect(gits.filter((words) => words.some((word) => outward.includes(word)))).toEqual([]);
  } finally {
    await close();
  }
});
