import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import { Reviews, type ReviewsHost } from "./reviews";

// Source: the approved plan's words, "hold the no-verdict notice while a
// reviewer's own background job still runs, keep it for real missing
// verdicts". The rule: a report with no verdict is told to the first mate
// exactly once, never while the reviewer's job counts as running, unless the
// reviewer's next report replaces it. Every order of the events below, up to
// the bound, runs on the real `Reviews`.
const EVENTS = ["report", "job starts", "job stops counting", "sweep", "restart"] as const;
type Event = (typeof EVENTS)[number];
const BOUND = 6;

function* orders(length: number): Generator<Event[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of orders(length - 1)) for (const event of EVENTS) yield [...rest, event];
}

async function run(order: readonly Event[]) {
  let job = false;
  const told: { report: string; whileJobRan: boolean }[] = [];
  const review = { id: "review", title: "Review", delivery: {} } as TaskRecord;
  const builder = { id: "builder", title: "Fix the meter test" } as TaskRecord;
  const tasks = {
    get: () => review,
    listActive: () => [review],
    lastReportEntries: () => [],
    delivery: {
      recordChangeEvidence: (_id: string, facts: object) => {
        // What the store keeps: a copy a restart reads back.
        review.delivery = JSON.parse(JSON.stringify({ ...review.delivery, ...facts }));
      },
    },
  };
  const host = {
    cards: { values: () => [] },
    reviewBuilderOf: () => builder,
    jobRunning: () => job,
    turnOwed: () => false,
    notifyOp: (wake: { facts: { excerpt: string } }) =>
      told.push({ report: wake.facts.excerpt, whileJobRan: job }),
  } as unknown as ReviewsHost;
  const start = () => new Reviews({ tasks } as never, host);
  let reviews = start();
  let reports = 0;
  const report = () =>
    reviews.settleReview(
      { id: "review", title: "Review", crewmate: "crewmate 1" } as never,
      `report ${++reports}`,
      undefined,
      [],
    );
  /** The reports the rule owes the first mate: each one no later report replaced while held. */
  const owed: string[] = [];
  let held: string | undefined;
  const settle = () => {
    if (held && !job) owed.push(held);
    if (!job) held = undefined;
  };
  for (const event of order) {
    if (event === "report") {
      await report();
      held = job ? `report ${reports}` : undefined;
      if (!job) owed.push(`report ${reports}`);
    } else if (event === "job starts") job = true;
    else if (event === "job stops counting") job = false;
    else if (event === "sweep") {
      reviews.tellHeldUnstated();
      settle();
    } else reviews = start();
  }
  job = false;
  reviews.tellHeldUnstated();
  reviews.tellHeldUnstated();
  settle();
  return { told, owed };
}

describe("a missing verdict held behind the reviewer's job", () => {
  it(`is told exactly once and never while the job runs, in every order of up to ${BOUND} events`, async () => {
    let checked = 0;
    for (let length = 1; length <= BOUND; length++)
      for (const order of orders(length)) {
        const { told, owed } = await run(order);
        const at = order.join(", ");
        expect(
          told.map(({ report }) => report),
          at,
        ).toEqual(owed);
        expect(
          told.filter((notice) => notice.whileJobRan),
          at,
        ).toEqual([]);
        checked++;
      }
    expect(checked).toBe(19_530);
  });
});
