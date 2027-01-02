import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { AutomationRunRecord } from "@shared/automation";
import {
  IntegrationSettingsStore,
  IntegrationsService,
  standInIntegration,
} from "../../src/core/integrations";
import { Scheduler } from "../../src/core/orchestrator/scheduler";
import { openDatabase } from "../../src/core/storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../../src/core/storage/inboxStore";
import { ScheduleStore } from "../../src/core/storage/scheduleStore";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { readSavedData } from "./savedData";
import {
  automationWakeRecord,
  WAKE_RECORD,
  type WakeRecordSeen,
} from "./scenarios/automationWakeRecord";

/**
 * A scheduled wake binds to its run's record, so a time-sensitive prompt
 * can tell a late or folded run from one on time before acting on it
 * (docs/automation.md, "Running" and "Deliveries").
 *
 * - Promised result: each rule's wake names its run, and the first mate's
 *   read of that run (`automation.history` with `run`) answers the same run
 *   with the times the wake names. A clock rule on time names its planned
 *   and fired times a second apart; one whose next occurrence folded into it
 *   while it waited keeps its first times and says one more folded in, as
 *   its record's `missed` does. An event rule's run names its fired time;
 *   one that more events joined while it waited says they folded in, and its
 *   record counts them (`folded`) where a fresh one counts none, and one
 *   saved before events were marked leaves that count out. Each event run is
 *   found though fifty screened runs came after it. Each delivery is handled
 *   once the turn ends.
 * - Data: the rules saved through the core's own `Scheduler`, fired through
 *   its tick at times the test chooses, with the stand-in integration over a
 *   scratch items file and a screen that skips items named "Skip", before
 *   launch, so the launch's first drain serves every wake. One event run's
 *   saved events are rewritten without their marks, as an older build saved
 *   them.
 * - Completion signal: the first mate's request carrying the reads' results,
 *   then each named run's saved delivery.
 * - Platform prerequisites: none beyond the hermetic launcher.
 * - Shared resources: none; its own userData, HOME and items folder.
 */

type Fired = { id: number; planned_at: number; fired_at: number; delivery: string | null };

const ISO = "(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z)";
const iso = (ms: number) => new Date(ms).toISOString();

/** What the served wake says of a rule's run: its id, its times and what folded in. */
function wakeOf(served: string, rule: string) {
  const line = served.split("\n").find((text) => text.includes(`scheduled by automation ${rule} `));
  if (!line) throw new Error(`no wake for ${rule}`);
  return {
    run: Number(/, run (\d+)/.exec(line)?.[1]),
    planned: new RegExp(`planned for ${ISO}`).exec(line)?.[1],
    fired: new RegExp(`fired at ${ISO}`).exec(line)?.[1],
    more: Number(/(\d+) more occurrences? folded in/.exec(line)?.[1] ?? 0),
    foldedIn: line.includes("folded in"),
  };
}

test("a scheduled wake names its run and exact times, and the run's record answers the same", async () => {
  test.setTimeout(3 * 60_000);
  const userDataDir = scratchDir("infinitary-automation-wake-record-");
  const standIn = scratchDir("infinitary-stand-in-integration-");
  const items = join(standIn, "items.jsonl");
  writeFileSync(items, "");
  const integrations = new IntegrationsService({
    bindings: [standInIntegration({ dir: standIn })],
    store: new IntegrationSettingsStore(join(scratchDir("infinitary-integrations-"), "settings")),
  });
  const db = openDatabase(userDataDir);
  const inbox = new InboxStore(db);
  const store = new ScheduleStore(db);
  const now = Date.now();
  let clock = now - 3 * 60 * 60_000;
  const scheduler = new Scheduler({
    store,
    inbox,
    notify: (wake, origin) => inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin),
    broadcastEvent: () => {},
    now: () => clock,
    events: {
      find: (integration, event) => integrations.listenable(integration, event),
      look: (integration, event, cursor) => integrations.look(integration, event, cursor),
    },
    screen: async (_rule, found) =>
      found.map((item) =>
        item.summary.startsWith("Skip") ? { ...item, screened: true as const } : item,
      ),
  });
  const tick = async (at: number) => {
    clock = at;
    scheduler.tick(at);
    await scheduler.settled();
  };
  const arrive = (...arrived: [string, string][]) =>
    appendFileSync(
      items,
      arrived.map(([id, summary]) => `${JSON.stringify({ id, summary })}\n`).join(""),
    );
  const eventRule = (rule: { name: string; prompt: string }) =>
    scheduler.create(
      { kind: "event", integration: "Stand-in", event: "item_arrived", waitsFor: "real items" },
      rule.prompt,
      true,
      rule.name,
    );

  // Two items fire the first event rule's run; a third folds into it while
  // it waits unsent, and fires the other two rules' runs as it arrives. Fifty
  // screened looks then record runs after all three.
  const foldedEvents = eventRule(WAKE_RECORD.foldedEvents);
  await tick(clock + 60_000);
  arrive(["a1", "Invoice from Acme"], ["a2", "Quote from Bo"]);
  const foldedEventsAt = clock + 60_000;
  await tick(foldedEventsAt);
  const freshEvents = eventRule(WAKE_RECORD.freshEvents);
  const unmarkedEvents = eventRule(WAKE_RECORD.unmarkedEvents);
  await tick(clock + 60_000);
  arrive(["b1", "Order from Cy"]);
  const freshEventsAt = clock + 60_000;
  await tick(freshEventsAt);
  const [unmarkedRun] = scheduler.history(unmarkedEvents.id);
  if (!unmarkedRun) throw new Error("the unmarked rule's run was not recorded");
  db.prepare("UPDATE schedule_runs SET events = ? WHERE id = ?").run(
    JSON.stringify([{ id: "b1", summary: "Order from Cy" }]),
    unmarkedRun.id,
  );
  for (let index = 0; index < 50; index += 1) {
    arrive([`skip-${index}`, `Skip newsletter ${index}`]);
    await tick(clock + 60_000);
  }

  // Planned 45 minutes ago and fired a second later; the next occurrence,
  // 30 minutes on, folds into that delivery while it still waits unsent.
  const folded = scheduler.create(
    { kind: "every", minutes: 30 },
    WAKE_RECORD.folded.prompt,
    true,
    WAKE_RECORD.folded.name,
  );
  const foldedPlanned = now - 45 * 60_000;
  store.setNextFire(folded.id, foldedPlanned);
  await tick(foldedPlanned + 1_000);
  await tick((store.get(folded.id)?.nextFire ?? 0) + 2_000);

  const onTime = scheduler.create(
    { kind: "daily", hour: 14, minute: 0, timeZone: "America/Los_Angeles" },
    WAKE_RECORD.onTime.prompt,
    true,
    WAKE_RECORD.onTime.name,
  );
  const onTimePlanned = now - 60_000;
  store.setNextFire(onTime.id, onTimePlanned);
  await tick(onTimePlanned + 1_000);
  db.close();

  const seen: WakeRecordSeen = { turns: [], reads: [] };
  const app = await launchApp({
    withMockProvider: true,
    userDataDir,
    scenarios: [automationWakeRecord(seen)],
    env: { INFINITARY_STAND_IN_INTEGRATION: standIn },
  });
  try {
    await expect.poll(() => seen.reads.length, { timeout: 90_000 }).toBe(5);
    const delivered = (rule: string) =>
      readSavedData(
        userDataDir,
        (saved) =>
          saved
            .prepare(
              "SELECT id, planned_at, fired_at, delivery FROM schedule_runs WHERE schedule_id = ? AND delivery IS NOT 'screened' ORDER BY id",
            )
            .all(rule) as Fired[],
      );
    const newer = (rule: string, run: number) =>
      readSavedData(
        userDataDir,
        (saved) =>
          (
            saved
              .prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND id > ?")
              .get(rule, run) as { n: number }
          ).n,
      );
    const rules = [onTime, folded, freshEvents, foldedEvents, unmarkedEvents];
    expect(rules.map((rule) => delivered(rule.id).length)).toEqual([1, 1, 1, 1, 1]);

    const served = seen.turns.join("\n");
    const reads = seen.reads.map(
      (result) => (JSON.parse(result) as { read: string; value: AutomationRunRecord }).value,
    );
    const readOf = (run: number) => reads.find((read) => read.id === run);

    const onTimeWake = wakeOf(served, onTime.id);
    expect(onTimeWake).toMatchObject({
      planned: iso(onTimePlanned),
      fired: iso(onTimePlanned + 1_000),
      more: 0,
      foldedIn: false,
    });
    expect(readOf(onTimeWake.run)).toMatchObject({
      plannedAt: onTimePlanned,
      firedAt: onTimePlanned + 1_000,
      catchUp: false,
      missed: 0,
      delivery: "waiting",
    });

    const foldedWake = wakeOf(served, folded.id);
    expect(foldedWake).toMatchObject({
      planned: iso(foldedPlanned),
      fired: iso(foldedPlanned + 1_000),
      more: 1,
    });
    expect(readOf(foldedWake.run)).toMatchObject({
      plannedAt: foldedPlanned,
      firedAt: foldedPlanned + 1_000,
      catchUp: true,
      missed: foldedWake.more,
      delivery: "waiting",
    });

    const freshWake = wakeOf(served, freshEvents.id);
    expect(freshWake).toMatchObject({ planned: undefined, fired: iso(freshEventsAt) });
    expect(freshWake.foldedIn).toBe(false);
    expect(readOf(freshWake.run)).toMatchObject({
      plannedAt: freshEventsAt,
      firedAt: freshEventsAt,
      catchUp: false,
      missed: 0,
      events: 1,
      folded: 0,
      delivery: "waiting",
    });

    const foldedEventsWake = wakeOf(served, foldedEvents.id);
    expect(foldedEventsWake).toMatchObject({ planned: undefined, fired: iso(foldedEventsAt) });
    expect(foldedEventsWake.foldedIn).toBe(true);
    expect(readOf(foldedEventsWake.run)).toMatchObject({
      plannedAt: foldedEventsAt,
      firedAt: foldedEventsAt,
      catchUp: false,
      missed: 0,
      events: 3,
      folded: 1,
      delivery: "waiting",
    });

    // An event rule's run saved before events were marked: its record
    // leaves the count out, so it cannot pass for a fresh run.
    const unmarkedWake = wakeOf(served, unmarkedEvents.id);
    expect(unmarkedWake).toMatchObject({ planned: undefined, fired: iso(freshEventsAt) });
    const unmarkedRead = readOf(unmarkedWake.run);
    expect(unmarkedRead).toMatchObject({
      plannedAt: freshEventsAt,
      firedAt: freshEventsAt,
      catchUp: false,
      missed: 0,
      events: 1,
      delivery: "waiting",
    });
    expect(unmarkedRead).not.toHaveProperty("folded");

    expect(newer(freshEvents.id, freshWake.run)).toBe(50);
    expect(newer(foldedEvents.id, foldedEventsWake.run)).toBe(50);
    expect(newer(unmarkedEvents.id, unmarkedWake.run)).toBe(50);

    const wakes = [onTimeWake, foldedWake, freshWake, foldedEventsWake, unmarkedWake];
    expect(wakes.map((wake) => wake.run)).toEqual(rules.map((rule) => delivered(rule.id)[0]?.id));

    await expect
      .poll(() => rules.flatMap((rule) => delivered(rule.id).map((run) => run.delivery)), {
        timeout: 60_000,
      })
      .toEqual(["handled", "handled", "handled", "handled", "handled"]);

    const kept = [
      "The first mate's turn, as served:",
      served,
      "",
      "Its reads of each named run:",
      ...reads.map((read) => JSON.stringify(read)),
      "",
      "Saved delivered runs after the turn:",
      ...rules.map((rule) => `${rule.name}: ${JSON.stringify(delivered(rule.id))}`),
      `Runs after each event run: ${newer(freshEvents.id, freshWake.run)}, ${newer(foldedEvents.id, foldedEventsWake.run)} and ${newer(unmarkedEvents.id, unmarkedWake.run)}`,
    ].join("\n");
    writeFileSync(test.info().outputPath("wake-record.txt"), kept);
    const evidence = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidence) writeFileSync(join(evidence, "wake-record.txt"), kept);
  } finally {
    await app.close();
  }
});
