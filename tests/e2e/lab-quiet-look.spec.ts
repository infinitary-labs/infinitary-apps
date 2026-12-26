/**
 * Lab journey, kept as evidence and never committed: carried by a short-lived check branch for its run.
 * The model is a stand-in. Between launches, with the app closed, it makes the crewmate's
 * last conversation one its provider cannot reopen and dates its last ledger row as a Claude request 53 minutes ago, since a
 * real look needs 50 idle minutes on a Claude subscription. Everything else is the app's own.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { QUIET_LOOK_OPENING } from "../../src/core/orchestrator/quietLook";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { TaskService } from "../../src/core/tasks/taskService";
import { CLAUDE_PROVIDER_ID } from "../../src/shared/providers";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { type LaunchedApp, launchApp } from "./launch";
import {
  type MockProviderServer,
  type Scenario,
  SPAWN_PROMPT_MARKER,
  startMockProvider,
} from "./mockProvider";
import { promptInput } from "./prompt";
import { calledTool, sinceLastUser } from "./providerRequest";
import { readSavedData } from "./savedData";

const TITLE = "Ask support about the meter";
const LOOK_ANSWER = "Nothing new; I still wait for support.";
const MAIL = "Support answered the ticket; read it.";
const MAIL_ANSWER = "Support says the meter is fixed.";
const RESTARTED = "Your conversation has restarted:";
const until = new Date(Date.now() + 10 * 3_600_000).toISOString();

const support: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, hasToolResults }) => {
    if (!wantsStream) return undefined;
    const turn = sinceLastUser(body);
    if (isFirstmate) {
      const hold = /Hold ([A-Z][A-Z0-9]*-\d+) for support\./.exec(turn.user);
      const tell = /Tell ([A-Z][A-Z0-9]*-\d+) support answered\./.exec(turn.user);
      if (!hold && !tell) return undefined;
      if (hasToolResults) return { text: "Done." };
      return {
        calls: [
          hold
            ? {
                name: "update_task",
                args: {
                  task: hold[1] ?? "",
                  hold: { until, reason: "support answers the ticket" },
                },
              }
            : { name: "steer_crewmate", args: { task_id: tell?.[1] ?? "", message: MAIL } },
        ],
      };
    }
    if (!body.includes(TITLE)) return undefined;
    if (turn.user.includes(QUIET_LOOK_OPENING)) return { text: LOOK_ANSWER };
    if (turn.user.includes(MAIL)) return { text: MAIL_ANSWER };
    if (calledTool(body, "report")) return { text: "The ticket is sent." };
    return {
      calls: [
        {
          name: "report",
          args: {
            text: "The ticket is sent.",
            check_back: { minutes: 90, waiting_for: "support" },
          },
        },
      ],
    };
  };

test("a quiet look in a new conversation keeps the hold; a message there ends it", async () => {
  test.setTimeout(420_000);
  const userDataDir = scratchDir("infinitary-lab-look-");
  const mockProvider: MockProviderServer = await startMockProvider({ scenarios: [support] });
  const open = () => launchApp({ reuseMockProvider: mockProvider, userDataDir });
  let launched: LaunchedApp | undefined = await open();
  const log: Record<string, unknown> = {};
  try {
    const send = async (words: string) => {
      if (!launched) throw new Error("The app is closed.");
      await waitForFirstmateIdle(launched.page);
      const input = promptInput(launched.page);
      await input.click();
      await input.fill(words);
      await input.press("Enter");
    };
    const task = () =>
      readSavedData(
        userDataDir,
        (db) =>
          db
            .prepare(
              `SELECT t.id, t.key, t.activity, t.gate_kind, t.gate_until, t.gate_reason, e.idle_since, e.recovery_rung, e.session_file
             FROM tasks t JOIN task_execution e ON e.task_id = t.id WHERE t.title = ?`,
            )
            .get(TITLE) as Record<string, string | number | null> | undefined,
      );
    const wait = () => {
      const { session_file: _file, ...rest } = task() ?? {};
      return rest;
    };
    const reports = () =>
      readSavedData(userDataDir, (db) =>
        db
          .prepare("SELECT text FROM task_events WHERE task_id = ? AND kind = 'report' ORDER BY id")
          .pluck()
          .all(task()?.id),
      );
    const told = () =>
      mockProvider
        .requestBodies()
        .filter((body) => !body.includes(FIRSTMATE_PERSONA) && body.includes(TITLE))
        .map((body) => sinceLastUser(body).user);
    const firstmateHeard = (words: string) =>
      mockProvider
        .requestBodies()
        .filter((body) => body.includes(FIRSTMATE_PERSONA) && body.includes(words)).length;
    const reopenInNewConversation = async (dateLedger: boolean) => {
      if (launched) await waitForFirstmateIdle(launched.page);
      await launched?.close();
      launched = undefined;
      const id = String(task()?.id);
      const db = openDatabase(userDataDir);
      new TaskService({ db }).turns.setSessionFile(id, randomUUID());
      if (dateLedger) {
        const changed = db
          .prepare(
            `UPDATE usage_events SET provider = ?, cache_lifetime = '1h', request_started_at = ?
           WHERE id = (SELECT id FROM usage_events WHERE task_id = ? AND question IS NULL ORDER BY at DESC, id DESC LIMIT 1)`,
          )
          .run(CLAUDE_PROVIDER_ID, Date.now() - 53 * 60_000, id);
        expect(changed.changes).toBe(1);
      }
      db.close();
      launched = await open();
    };

    await send(`${SPAWN_PROMPT_MARKER} ${TITLE}`);
    await expect.poll(() => task()?.gate_kind, { timeout: 40_000 }).toBe("at-time");
    await expect.poll(() => task()?.activity).toBe("idle");
    await send(`Hold ${task()?.key} for support.`);
    await expect.poll(() => task()?.gate_reason).toContain("support answers the ticket");
    const before = wait();
    const reportsBefore = reports();
    log.look = { before, reportsBefore };

    await reopenInNewConversation(true);
    await expect
      .poll(() => told().filter((words) => words.includes(QUIET_LOOK_OPENING)).length, {
        timeout: 200_000,
      })
      .toBe(1);
    const lookPrompt = told().at(-1) ?? "";
    // The look's turn has ended: its request is marked as a look's, or, with the bug, its words became a report.
    const lookTurns = () =>
      Number(
        readSavedData(userDataDir, (db) =>
          db
            .prepare(
              "SELECT COUNT(*) FROM usage_events WHERE task_id = ? AND quiet_look IS NOT NULL",
            )
            .pluck()
            .get(task()?.id),
        ),
      );
    await expect
      .poll(() => lookTurns() > 0 || reports().length > reportsBefore.length, { timeout: 40_000 })
      .toBe(true);
    await expect.poll(() => task()?.activity).toBe("idle");
    if (launched) await waitForFirstmateIdle(launched.page);
    log.look = {
      before,
      reportsBefore,
      prompt: lookPrompt,
      after: wait(),
      reportsAfter: reports(),
      firstmateHeard: firstmateHeard(LOOK_ANSWER),
    };
    expect.soft(lookPrompt).toContain(RESTARTED);
    expect.soft(wait()).toEqual(before);
    expect.soft(reports()).toEqual(reportsBefore);
    expect.soft(firstmateHeard(LOOK_ANSWER)).toBe(0);

    await reopenInNewConversation(false);
    const beforeMessage = wait();
    await send(`Tell ${task()?.key} support answered.`);
    await expect.poll(reports, { timeout: 40_000 }).toContain(MAIL_ANSWER);
    await expect.poll(() => firstmateHeard(MAIL_ANSWER), { timeout: 40_000 }).toBeGreaterThan(0);
    const mailPrompt = told().find((words) => words.includes(MAIL)) ?? "";
    log.message = {
      before: beforeMessage,
      prompt: mailPrompt,
      after: wait(),
      reports: reports(),
      firstmateHeard: firstmateHeard(MAIL_ANSWER),
    };
    expect.soft(mailPrompt).toContain(RESTARTED);
    expect.soft(wait().gate_kind).toBeNull();
  } finally {
    const out = test.info().outputPath("evidence");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "lab-quiet-look.json"), JSON.stringify(log, null, 2));
    console.log(JSON.stringify(log, null, 2));
    await launched?.close();
    await mockProvider.close();
  }
});
