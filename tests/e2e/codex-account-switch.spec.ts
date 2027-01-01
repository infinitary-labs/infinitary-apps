import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CutOff } from "@shared/authFailure";
import { reportSummary } from "@shared/feed";
import type { AccountRecord } from "../../src/core/pi/accountVault";
import { InboxStore } from "../../src/core/storage/inboxStore";
import { TaskStore } from "../../src/core/storage/taskRecords";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  type CodexAnswer,
  type CodexRequest,
  type CodexStandIn,
  startCodexStandIn,
} from "../helpers/codexDialect";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountAuth, seedAccountRegistry, seedAccountStore } from "./accountFixtures";
import { FIRSTMATE_MODEL_KEY } from "./claudeCrew";
import { type LaunchedApp, launchApp } from "./launch";
import { mainProcessSettled } from "./mainProcess";
import { MOCK_KEY_PROVIDER_ID } from "./mockModels";
import { SPAWN_PROMPT_MARKER, STEER_PROMPT_MARKER } from "./mockProvider";
import { seedQuotaFixture } from "./quotaFixtures";
import { reportLine, taskKey } from "./rails";
import { readSavedData } from "./savedData";
import { asServed } from "./servedCalls";

/**
 * Work on a Codex account that reached its usage limit moves by itself to
 * another Codex account its project may use, and waits when there is none
 * (docs/claude-client.md, "Moving work between Claude accounts"; #448). The
 * crewmate's turns run on Pi's own Codex client against a loopback stand-in
 * for the service, so what the app reads is what that client makes of each
 * refusal: the stream's `error` event for a spent plan, and an HTTP 429 for a
 * rate limit, which the client words as a usage limit too.
 */

const FIRST = { id: "acct_codex_first", label: "Codex A", chatgpt: "chatgpt-first" };
const SECOND = { id: "acct_codex_second", label: "Codex B", chatgpt: "chatgpt-second" };
const TITLE = "tally the mooring lines";
const STEER = "and count the cleats too";
const FIRST_REPORT = "The mooring lines are tallied: twelve.";
const MOVED_REPORT = "The cleats are counted too.";

const SPENT_PLAN: CodexAnswer = {
  streamError: { type: "usage_limit_reached", message: "The usage limit has been reached" },
};
const RATE_LIMITED: CodexAnswer = {
  refused: { status: 429, message: "Rate limit reached for requests" },
};

let launched: LaunchedApp | undefined;
let service: CodexStandIn | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await service?.close();
  service = undefined;
});

/** A made-up ChatGPT token: Codex's client reads the account id from its claims. */
function chatgptToken(accountId: string): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    part({ alg: "none", typ: "JWT" }),
    part({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }),
    "e2e",
  ].join(".");
}

function seedAccounts(userDataDir: string, secondUseOn?: string[]): void {
  const accounts: AccountRecord[] = [
    {
      id: "acct_openrouter_mate",
      providerId: MOCK_KEY_PROVIDER_ID,
      kind: "api_key",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
  ];
  seedAccountStore(userDataDir, MOCK_KEY_PROVIDER_ID, "acct_openrouter_mate");
  seedAccountAuth(userDataDir, MOCK_KEY_PROVIDER_ID, "acct_openrouter_mate", {
    [MOCK_KEY_PROVIDER_ID]: { type: "api_key", key: "sk-or-mock-key" },
  });
  for (const account of [FIRST, SECOND]) {
    seedAccountStore(userDataDir, "openai-codex", account.id);
    seedAccountAuth(userDataDir, "openai-codex", account.id, {
      "openai-codex": {
        type: "oauth",
        access: chatgptToken(account.chatgpt),
        refresh: "fake-refresh",
        expires: Date.now() + 30 * 24 * 3600 * 1000,
      },
    });
    accounts.push({
      id: account.id,
      providerId: "openai-codex",
      kind: "subscription_oauth",
      label: account.label,
      enabled: true,
      createdAt: Date.parse("2026-08-02T00:00:00Z"),
      ...(account === SECOND && secondUseOn ? { useOn: secondUseOn } : {}),
    });
  }
  // Crew work starts on the first account.
  seedAccountRegistry(userDataDir, accounts, { "openai-codex": FIRST.id });
}

/**
 * Both allowances as last read: the first account's session window is the one
 * that runs out. It reads above `CREW_NEAR_FLOOR_PERCENT`, below which a new
 * task leaves the preferred account for the fuller one before any limit.
 */
function allowances(resetsAt: number): string {
  const row = (accountId: string, accountLabel: string, session: number) => ({
    provider: "codex",
    label: "Codex",
    accountId,
    accountLabel,
    status: "ok" as const,
    stale: false,
    windows: [
      {
        id: "five_hour",
        label: "session",
        percentRemaining: session,
        pace: "behind" as const,
        resetText: "resets later",
        resetsAtMs: resetsAt,
        windowSeconds: 18_000,
      },
      {
        id: "weekly",
        label: "week",
        percentRemaining: 70,
        pace: "behind" as const,
        resetText: "resets later",
        resetsAtMs: resetsAt + 4 * 24 * 3600 * 1000,
        windowSeconds: 604_800,
      },
    ],
  });
  return seedQuotaFixture(scratchDir("infinitary-codex-switch-quota-"), {
    generatedAt: new Date().toISOString(),
    fetchedAt: Date.now(),
    providers: [row(FIRST.id, FIRST.label, 30), row(SECOND.id, SECOND.label, 90)],
  });
}

/** The answer the first account's plan gives from now on, and how many requests met it. */
type Limit = { by?: CodexAnswer; met: number };

/** The crewmate's requests on one ChatGPT account, oldest first. */
const crewRequests = (chatgpt: string) =>
  (service?.requests ?? []).filter((request) => isCrew(request) && request.account === chatgpt);

function isCrew(request: CodexRequest): boolean {
  return !request.summary && request.raw.includes(TITLE);
}

/** The crewmate's report, through the tool its request serves for it. */
function reporting(request: CodexRequest, text: string): CodexAnswer {
  const { name, args } = asServed(request.raw, { name: "report", args: { text } }, false);
  return { call: { name, arguments: args } };
}

/**
 * The crewmate reports once, then answers the captain's next word. While
 * `limit.by` is set, the first account's requests for that word meet it.
 */
function crewmate(limit: Limit): (request: CodexRequest) => CodexAnswer {
  return (request) => {
    if (!isCrew(request)) return { text: "ok", stop: "complete" };
    if (!request.raw.includes(STEER)) {
      return request.raw.includes('"function_call_output"')
        ? { text: "done", stop: "complete" }
        : reporting(request, FIRST_REPORT);
    }
    if (limit.by && request.account === FIRST.chatgpt) {
      limit.met += 1;
      return limit.by;
    }
    return request.raw.includes(MOVED_REPORT)
      ? { text: "done", stop: "complete" }
      : reporting(request, MOVED_REPORT);
  };
}

async function say(page: Page, words: string): Promise<void> {
  const input = page.getByRole("textbox", { name: "Task prompt" });
  await input.click();
  await input.fill(words);
  await input.press("Enter");
}

/** Start the app with its crew on the first Codex account, one crewmate having reported there. */
async function reportedOnFirst(limit: Limit, secondUseOn?: string[]) {
  const resetsAt = Date.now() + 2 * 3600 * 1000;
  service = await startCodexStandIn(crewmate(limit));
  const codexUrl = service.url;
  const userDataDir = scratchDir("infinitary-e2e-");
  seedAccounts(userDataDir, secondUseOn);
  launched = await launchApp({
    withMockProvider: true,
    userDataDir,
    modelsJson: (port) =>
      JSON.stringify({
        providers: {
          [MOCK_KEY_PROVIDER_ID]: { baseUrl: `http://127.0.0.1:${port}/v1` },
          "openai-codex": { baseUrl: codexUrl },
        },
      }),
    env: { INFINITARY_QUOTA_FIXTURE_DIR: allowances(resetsAt) },
  });
  const { page, app } = launched;
  // The first mate answers on a model of its own, so only the crew meets the limit.
  const slots = () =>
    page.evaluate(async (key) => {
      const view = await window.infinitary.models.slots();
      return view.models.find((model) => `${model.provider}/${model.id}` === key)?.slots ?? null;
    }, FIRSTMATE_MODEL_KEY);
  await expect.poll(slots, { timeout: 30_000 }).not.toBeNull();
  const [provider, ...id] = FIRSTMATE_MODEL_KEY.split("/");
  await page.evaluate((model) => window.infinitary.settings.setFirstmateModel(model), {
    provider: provider as string,
    id: id.join("/"),
  });
  await page.evaluate(() => window.infinitary.quota.refresh());
  await mainProcessSettled(app);
  await expect(page.getByRole("textbox", { name: "Task prompt" })).toBeEnabled({
    timeout: 30_000,
  });
  await say(page, `${SPAWN_PROMPT_MARKER} ${TITLE}`);
  const key = await taskKey(page, TITLE);
  await expect(reportLine(page, key).filter({ hasText: reportSummary(FIRST_REPORT) })).toBeVisible({
    timeout: 45_000,
  });
  const taskId = (await page.evaluate(
    async (wanted) =>
      (await window.infinitary.tasks.board()).tasks.find((task) => task.title === wanted)?.id,
    TITLE,
  )) as string;
  const accountOf = () =>
    readSavedData(userDataDir, (db) => new TaskStore(db).get(taskId))?.accountId;
  expect(accountOf()).toBe(FIRST.id);
  const timeline = () =>
    readSavedData(
      userDataDir,
      (db) =>
        db
          .prepare("SELECT actor, text FROM task_events WHERE task_id = ? ORDER BY at, id")
          .all(taskId) as { actor: string; text: string }[],
    );
  /** The words and cut-off of the task's newest failed turn. */
  const failure = () => {
    const row = readSavedData(userDataDir, (db) =>
      db
        .prepare(
          "SELECT data_json AS data FROM task_events WHERE task_id = ? AND kind = 'failed' ORDER BY id DESC LIMIT 1",
        )
        .get(taskId),
    ) as { data: string } | undefined;
    return row && (JSON.parse(row.data) as { error: string; cutOff?: CutOff });
  };
  /** The words still waiting for the crewmate, as saved. */
  const waiting = () => readSavedData(userDataDir, (db) => new InboxStore(db).allFor(taskId));
  /** The cut-off standing on the first account, as saved. */
  const held = () =>
    (
      JSON.parse(readFileSync(join(userDataDir, "accounts", "registry.json"), "utf8")) as {
        accounts: AccountRecord[];
      }
    ).accounts.find((account) => account.id === FIRST.id)?.cutOff;
  return { page, app, key, resetsAt, accountOf, timeline, failure, waiting, held };
}

type Work = Awaited<ReturnType<typeof reportedOnFirst>>;

/**
 * The failed turn's record is what looks for a move, so once the main process
 * settles after it, a move that was coming would have been made.
 */
async function staysOnFirst({ app, accountOf }: Work): Promise<void> {
  await mainProcessSettled(app);
  expect(accountOf()).toBe(FIRST.id);
  expect(crewRequests(SECOND.chatgpt)).toEqual([]);
}

/** The captain's next word for the crewmate, which the first account's plan is asked to answer. */
const steer = (page: Page) => say(page, `${STEER_PROMPT_MARKER}${TITLE}: ${STEER}`);

test("work on a Codex account at its usage limit moves by itself to the other Codex account", async () => {
  const limit: Limit = { met: 0 };
  const work = await reportedOnFirst(limit);
  const { page, key } = work;

  limit.by = SPENT_PLAN;
  await steer(page);
  await expect.poll(work.accountOf, { timeout: 45_000 }).toBe(SECOND.id);
  await expect(reportLine(page, key).filter({ hasText: reportSummary(MOVED_REPORT) })).toBeVisible({
    timeout: 45_000,
  });
  // The other account was sent the conversation so far, the word that met the limit included.
  const [moved] = crewRequests(SECOND.chatgpt);
  expect(moved?.raw).toContain(FIRST_REPORT);
  expect(moved?.raw).toContain(STEER);
  // Asked once: the spent account is not tried again before its reset.
  expect(limit.met).toBe(1);
  expect(work.held()).toMatchObject({ class: "no_headroom", resetsAt: work.resetsAt });
  expect(work.timeline()).toContainEqual({
    actor: "host",
    text: m.crewmateRanOutMoved({ from: FIRST.label, provider: "Codex", account: SECOND.label }),
  });
  const cards = await page.evaluate(async () =>
    (await window.infinitary.cards.list()).map((card) => card.title),
  );
  expect(cards).not.toContain(m.cardClaudeSwitchTitle({ to: SECOND.label }));
});

test("work on a Codex account at its usage limit waits for the reset when no other account may serve it", async () => {
  const limit: Limit = { met: 0 };
  const work = await reportedOnFirst(limit, ["another-project"]);

  limit.by = SPENT_PLAN;
  await steer(work.page);
  await expect
    .poll(work.failure, { timeout: 45_000 })
    .toMatchObject({ cutOff: { class: "no_headroom" } });
  await staysOnFirst(work);
  expect(work.held()).toMatchObject({ class: "no_headroom", resetsAt: work.resetsAt });
  expect(limit.met).toBe(1);
});

test("a Codex rate limit stays an ordinary retry on the same account", async () => {
  const limit: Limit = { met: 0 };
  const work = await reportedOnFirst(limit);

  limit.by = RATE_LIMITED;
  await steer(work.page);
  // The failed turn is on the record, in the words Pi gives a rate limit.
  await expect
    .poll(work.failure, { timeout: 90_000 })
    .toMatchObject({ error: expect.stringContaining("usage limit") });
  expect(work.failure()?.cutOff).toBeUndefined();
  expect(work.held()).toBeUndefined();
  await staysOnFirst(work);
  // The word is kept for another try in minutes, not for the allowance's reset.
  const [word, ...others] = work.waiting();
  expect(others).toEqual([]);
  expect(JSON.stringify(word)).toContain(STEER);
  expect(word).toMatchObject({ failures: 1, escalatedAt: null });
  expect(word?.nextAttemptAt).toBeGreaterThan(Date.now());
  expect(word?.nextAttemptAt).toBeLessThan(work.resetsAt);
});
