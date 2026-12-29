import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { GateRecord } from "@shared/actionGate";
import { scratchDir } from "../helpers/scratchDirs";
import { stopHookHome } from "./hooksFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import {
  BLOCKER_TEXT,
  FINISH_MARKER,
  FINISHED_TEXT,
  finishHooks,
  finishResults,
  OUTCOME_TITLE,
  PROGRESS_TEXT,
  QUESTION_TITLE,
  SLOW_FINISH_MARKER,
  slowFinishHooks,
} from "./scenarios/finishHooks";

/**
 * Issue #2112's third ask: "When the command fails, its words go back to the
 * crewmate and the card waits, as Claude Code's Stop hook does", on every
 * model; and its approved plan: "A blocker report, a question card and a
 * progress note always pass". The person's hook is a real script turned on
 * in Settings, and a Pi crewmate on the stand-in model takes each step.
 */

const HOOK_WORDS = "the hull is not sealed";

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

async function commission(page: Page, marker = FINISH_MARKER): Promise<string> {
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${marker}`);
  await input.press("Enter");
  let id = "";
  await expect
    .poll(
      async () => {
        const board = await page.evaluate(() => window.infinitary.tasks.board());
        id = board.tasks.find((row) => row.title.includes(marker))?.id ?? "";
        return id;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  return id;
}

/** Waits for the script's `count` tool results, and keeps them as proof under `file`. */
async function resultsRead(count: number, file: string): Promise<void> {
  await expect.poll(() => finishResults.length, { timeout: 90_000 }).toBe(count);
  writeFileSync(test.info().outputPath(file), JSON.stringify(finishResults, null, 2));
}

async function turnOnHooks(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const api = window.infinitary.settings;
    const view = await api.changeHooks({ kind: "enabled", enabled: true });
    for (const row of view.rows)
      await api.changeHooks({ kind: "on", id: row.hook.id, fingerprint: row.hook.fingerprint });
  });
  const view = await page.evaluate(() => window.infinitary.settings.getHooks());
  expect(view.rows.map((row) => [row.hook.event, row.state])).toEqual([["Stop", "on"]]);
}

test("a Stop hook holds a Pi crewmate's outcome card and finished report until it passes, and never its question, progress note or blocker", async () => {
  test.setTimeout(180_000);
  const scratch = scratchDir("infinitary-hooks-finish-");
  const sealed = join(scratch, "sealed");
  const inputs = join(scratch, "inputs.jsonl");
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [finishHooks(sealed)],
    prepareHome: stopHookHome(
      `cat >> '${inputs}'; echo >> '${inputs}'; test -f '${sealed}' && exit 0; echo "${HOOK_WORDS}" >&2; exit 2`,
    ),
  });
  const { page } = launched;

  await test.step("the person turns the hook on", () => turnOnHooks(page));

  const taskId = await commission(page);
  await resultsRead(8, "finish-results.json");
  const [heldCard, heldReport, question, progress, blocker, , shown, finished] = finishResults;

  await test.step("the outcome card and the finished report are held and the crewmate reads the hook's words", () => {
    for (const held of [heldCard, heldReport]) {
      expect(held).toContain(HOOK_WORDS);
      expect(held).toContain("Nothing was sent");
    }
  });

  await test.step("the question, progress note and blocker leave, the outcome and the finished report once the hook passes", async () => {
    for (const sent of [question, progress, blocker, shown, finished])
      expect(sent).not.toContain(HOOK_WORDS);
    const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
    const said = JSON.stringify(detail?.events ?? []);
    expect(said).toContain(PROGRESS_TEXT);
    expect(said).toContain(BLOCKER_TEXT);
    expect(said).toContain(FINISHED_TEXT);
    const cards = await page.evaluate(() => window.infinitary.cards.list());
    const titles = cards.filter((card) => card.taskId === taskId).map((card) => card.title);
    expect(titles.sort()).toEqual([OUTCOME_TITLE, QUESTION_TITLE].sort());
    const stops = (detail?.events ?? []).flatMap((event) =>
      event.data?.actionGate ? [event.data.actionGate as GateRecord] : [],
    );
    expect(stops.map(({ run, step }) => [run, step])).toEqual([
      [false, "hook"],
      [false, "hook"],
    ]);
  });

  await test.step("the hook ran on those four steps alone, and read which ones follow a refusal", () => {
    expect(existsSync(inputs)).toBe(true);
    const read = readFileSync(inputs, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(read.map((input) => [input.hook_event_name, input.stop_hook_active])).toEqual([
      ["Stop", false],
      ["Stop", true],
      ["Stop", true],
      ["Stop", false],
    ]);
    expect(read[3]?.last_assistant_message).toBe(FINISHED_TEXT);
  });
});

// The independent review of issue #2112's change: every crewmate of a shipped
// build finishes through its shell commands, whose shell gives up after 3 seconds.
test("a Stop hook slower than the shell's limit answers a Pi crewmate's shell command, and a blocker leaves meanwhile", async () => {
  test.setTimeout(180_000);
  const scratch = scratchDir("infinitary-hooks-slow-finish-");
  const sealed = join(scratch, "sealed");
  launched = await launchApp({
    withMockProvider: true,
    // The empty setting reads the shipped switch, which serves commands.
    env: { INFINITARY_APP_TOOL_COMMANDS: "" },
    scenarios: [slowFinishHooks(sealed)],
    prepareHome: stopHookHome(
      `cat >/dev/null; sleep 9; test -f '${sealed}' && exit 0; echo "${HOOK_WORDS}" >&2; exit 2`,
    ),
  });
  const { page } = launched;
  await turnOnHooks(page);
  const taskId = await commission(page, SLOW_FINISH_MARKER);
  await resultsRead(2, "slow-finish-results.json");
  const [held = "", passed = ""] = finishResults;
  expect(held.indexOf("blocker sent")).toBeGreaterThan(-1);
  expect(held.indexOf(HOOK_WORDS)).toBeGreaterThan(held.indexOf("blocker sent"));
  expect(passed).toContain("Reported.");
  await expect
    .poll(async () => {
      const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
      const said = JSON.stringify(detail?.events ?? []);
      return [BLOCKER_TEXT, FINISHED_TEXT].map((text) => said.includes(text));
    })
    .toEqual([true, true]);
});
