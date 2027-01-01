import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { GateRecord } from "@shared/actionGate";
import { catalogRefreshesSettled } from "../../src/core/pi/modelRuntime";
import { TaskStore } from "../../src/core/storage/taskRecords";
import { scratchDir } from "../helpers/scratchDirs";
import { launchClaudeCrew } from "./claudeCrew";
import { userHooksHome } from "./hooksFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import {
  CLAUDE_CREWMATE_MARKER,
  type MockProviderServer,
  SPAWN_PROMPT_MARKER,
  STEER_PROMPT_MARKER,
} from "./mockProvider";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import { reportLine, taskKey } from "./rails";
import { readSavedData } from "./savedData";
import {
  HELD_PROGRESS,
  messageHooks,
  STEER_WORDS,
  STEERED_MARKER,
  STEERED_REPORT,
} from "./scenarios/messageHooks";

/**
 * Issue #3579's approved plan, in the first part the maintainers asked for: the
 * person's Claude Code `UserPromptSubmit` hooks, turned on in Settings, run for
 * crewmates on the computer where the first mate lives on each brief, delivered
 * message and steer, and what they print leads the message the crewmate's model
 * reads; and the owner's answer "Add words only: a block is recorded, and the
 * message still reaches the crewmate". Each hook is a real command in the
 * throwaway home's ~/.claude/settings.json, the prompt hook a script there that
 * keeps every input it reads; the stand-in model's served requests say what
 * each crewmate's model read (docs/hooks.md, "At a message").
 */

const PROMPT_WORDS = "Tide table: high water at 06:10, low water at 12:25.";
const BLOCKED = "cat >/dev/null; echo 'The harbour master is ashore.' >&2; exit 2";
const DECLINED = `cat >/dev/null; echo '{"decision":"block","reason":"No soundings after dark."}'`;
const SLOW = "cat >/dev/null; sleep 5";

type HookInput = {
  hook_event_name?: string;
  prompt?: string;
  cwd?: string;
  session_id?: string;
};

const command = (line: string, timeout?: number) => ({
  type: "command",
  command: line,
  ...(timeout ? { timeout } : {}),
});

/** The prompt hook's script: it keeps each input it reads as one line of `log`, and prints its words. */
const keepsAndSays = (log: string) =>
  `input=$(cat); printf '%s\\n' "$input" >> '${log}'; echo '${PROMPT_WORDS}'`;

/** Each input a hook kept in `log`, oldest first. */
function inputs(log: string): HookInput[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as HookInput);
}

/** A commissioned task's own words, as its prompt hook reads them: the captain's ask, then its goal. */
const briefWords = (title: string) =>
  `${SPAWN_PROMPT_MARKER} ${title}\n\nComplete the task "${title}" and report the outcome.`;

/** The one line a message's blocking, failing and slow hooks leave on the timeline: a note naming each. */
const NOTE = {
  tool: "UserPromptSubmit",
  run: true,
  answer: "note",
  hooks: [BLOCKED, DECLINED, SLOW].map((line) => `Claude Code user settings: ${line}`).sort(),
};

const times = (text: string, part: string) => text.split(part).length - 1;

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await catalogRefreshesSettled();
  await launched?.close();
  launched = undefined;
});

/** Turns every hook row on, as the person would, at the fingerprint they saw; answers the rows' moments. */
async function turnOnHooks(page: Page): Promise<string[]> {
  await page.evaluate(async () => {
    const api = window.infinitary.settings;
    const view = await api.changeHooks({ kind: "enabled", enabled: true });
    for (const row of view.rows)
      await api.changeHooks({ kind: "on", id: row.hook.id, fingerprint: row.hook.fingerprint });
  });
  const view = await page.evaluate(() => window.infinitary.settings.getHooks());
  expect(view.rows.map((row) => row.state)).toEqual(view.rows.map(() => "on"));
  return view.rows.map((row) => row.hook.event).sort();
}

async function send(page: Page, words: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(words);
  await input.press("Enter");
}

async function commission(page: Page, title: string): Promise<string> {
  await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
  let id = "";
  await expect
    .poll(
      async () => {
        const board = await page.evaluate(() => window.infinitary.tasks.board());
        id = board.tasks.find((row) => row.title === title)?.id ?? "";
        return id;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  return id;
}

const worktreeOf = (app: LaunchedApp, taskId: string) =>
  readSavedData(app.userDataDir, (db) => new TaskStore(db).get(taskId)?.worktreeDir);

async function events(page: Page, taskId: string) {
  const detail = await page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
  return detail?.events ?? [];
}

/** The stand-in's crewmate requests that carry `marker`, oldest first. */
function crewRequests(provider: MockProviderServer, marker: string): string[] {
  return provider.requestBodies().filter((body) => {
    const first = providerMessages(body)[0];
    return first?.role === "user" && first.text.includes(`Goal: Complete the task "${marker}"`);
  });
}

function keep(name: string, value: unknown): void {
  writeFileSync(test.info().outputPath(name), JSON.stringify(value, null, 2));
}

test("brief-hook-words, steer-hook-words and block-goes-on: a Pi crewmate reads its hook's words and a blocking hook only writes a line", async () => {
  test.setTimeout(180_000);
  const prompts = join(scratchDir("infinitary-hooks-message-"), "prompts.jsonl");
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [messageHooks()],
    prepareHome: userHooksHome(
      (script) => ({
        UserPromptSubmit: [
          {
            hooks: [command(script), command(BLOCKED), command(DECLINED), command(SLOW, 1)],
          },
        ],
      }),
      keepsAndSays(prompts),
    ),
  });
  const app = launched;
  const { page } = app;
  const provider = app.mockProvider as MockProviderServer;

  await test.step("the person turns the four hooks on", async () => {
    expect(await turnOnHooks(page)).toEqual(Array(4).fill("UserPromptSubmit"));
  });

  const taskId = await commission(page, STEERED_MARKER);
  const brief = briefWords(STEERED_MARKER);
  /** The task's timeline lines the gate recorded for a hook, as each names its moment, answer and hooks. */
  const hookLines = async () =>
    (await events(page, taskId)).flatMap((event) => {
      const record = event.data?.actionGate as GateRecord | undefined;
      return record?.step === "hook"
        ? [
            {
              tool: record.tool,
              run: record.run,
              answer: record.hook?.answer,
              hooks: (record.hook?.name ?? "").split(", ").sort(),
            },
          ]
        : [];
    });

  await test.step("brief-hook-words: the brief's first request reads the hook's words ahead of it", async () => {
    await expect.poll(() => provider.heldThreadAnswers(), { timeout: 60_000 }).toBe(1);
    const [first = ""] = crewRequests(provider, STEERED_MARKER);
    const read = providerMessages(first)[0]?.text ?? "";
    expect(
      read.startsWith(`A hook added: ${PROMPT_WORDS}\n(End of what the hook added.)\n\n`),
    ).toBe(true);
    expect(read).toContain(brief.split("\n\n")[1]);
    expect(times(first, "A hook added: ")).toBe(1);
    const cwd = worktreeOf(app, taskId);
    expect(cwd).toBeTruthy();
    const [prompted, ...more] = inputs(prompts);
    expect(more).toEqual([]);
    expect(prompted).toEqual({
      session_id: expect.any(String),
      cwd,
      hook_event_name: "UserPromptSubmit",
      prompt: brief,
    });
  });

  await test.step("block-goes-on: the brief went on, and the hooks that blocked, failed or ran past their time are one line on the timeline", async () => {
    await expect.poll(hookLines, { timeout: 30_000 }).toEqual([NOTE]);
  });

  await test.step("steer-hook-words: the steer in the running turn reads the prompt hook's words", async () => {
    await send(page, `${STEER_PROMPT_MARKER}${STEERED_MARKER}: ${STEER_WORDS}`);
    await expect
      .poll(
        async () =>
          (await events(page, taskId)).some(
            (event) =>
              event.kind === "steered" &&
              (event.data as { outcome?: string } | undefined)?.outcome === "mid-turn",
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    provider.releaseThreadAnswer();
    await expect
      .poll(async () => JSON.stringify(await events(page, taskId)), { timeout: 60_000 })
      .toContain(STEERED_REPORT);
    keep("served-requests.json", crewRequests(provider, STEERED_MARKER).map(providerMessages));
    keep("prompt-hook-inputs.json", inputs(prompts));
    const took = crewRequests(provider, STEERED_MARKER).find((body) =>
      providerMessages(body).some((message) => message.text.includes(STEER_WORDS)),
    );
    const messages = providerMessages(took ?? "");
    const steer = messages.find((message) => message.text.includes(STEER_WORDS))?.text ?? "";
    expect(
      steer.startsWith(`A hook added: ${PROMPT_WORDS}\n(End of what the hook added.)\n\n`),
    ).toBe(true);
    expect(took).toContain(HELD_PROGRESS);
    expect(inputs(prompts).map(({ hook_event_name, prompt }) => [hook_event_name, prompt])).toEqual(
      [
        ["UserPromptSubmit", brief],
        ["UserPromptSubmit", STEER_WORDS],
      ],
    );
  });

  await test.step("block-goes-on: at the steer too, the hooks that answered nothing are one line on the timeline", async () => {
    await expect.poll(hookLines, { timeout: 30_000 }).toEqual([NOTE, NOTE]);
    keep("timeline-hook-lines.json", await hookLines());
  });
});

const CLAUDE_TITLE = `chart the reef behind a prompt hook ${CLAUDE_CREWMATE_MARKER}`;

test("claude-runtime: a Claude crewmate's client reads a prompt hook's words ahead of its brief, once", async () => {
  test.setTimeout(180_000);
  const prompts = join(scratchDir("infinitary-hooks-message-claude-"), "prompts.jsonl");
  launched = await launchClaudeCrew({
    prepareHome: userHooksHome(
      (script) => ({ UserPromptSubmit: [{ hooks: [command(script)] }] }),
      keepsAndSays(prompts),
    ),
  });
  const app = launched;
  const { page } = app;
  const provider = app.mockProvider as MockProviderServer;
  expect(await turnOnHooks(page)).toEqual(["UserPromptSubmit"]);
  const taskId = await commission(page, CLAUDE_TITLE);
  await expect(reportLine(page, await taskKey(page, CLAUDE_TITLE))).toBeVisible({
    timeout: 60_000,
  });
  const headers = provider.requestHeaders();
  const turns = provider
    .requestBodies()
    .filter(
      (body, index) =>
        headers[index]?.["user-agent"]?.startsWith("claude-cli/") && body.includes(CLAUDE_TITLE),
    );
  keep("served-requests.json", turns.map(providerMessages));
  keep("prompt-hook-inputs.json", inputs(prompts));
  const [first = ""] = turns;
  const read =
    providerMessages(first).find(
      (message) => message.role === "user" && message.text.includes(CLAUDE_TITLE),
    )?.text ?? "";
  const lead = read.indexOf(`A hook added: ${PROMPT_WORDS}\n(End of what the hook added.)\n\n`);
  expect(lead).toBeGreaterThanOrEqual(0);
  expect(lead).toBeLessThan(read.indexOf(`${SPAWN_PROMPT_MARKER} ${CLAUDE_TITLE}`));
  expect(times(first, PROMPT_WORDS)).toBe(1);
  expect(inputs(prompts)).toEqual([
    {
      session_id: expect.any(String),
      transcript_path: expect.any(String),
      cwd: worktreeOf(app, taskId),
      hook_event_name: "UserPromptSubmit",
      prompt: briefWords(CLAUDE_TITLE),
    },
  ]);
});
