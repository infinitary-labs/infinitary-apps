/**
 * Upstream issue #1852: a report that reached the home after its turn had
 * ended on another computer opened a turn that no answer from that computer
 * could end. The rule, checked over every order of events up to the bound:
 * once the computer answers that nothing works there, with every event taken,
 * no turn stays open on the home; and a report never ends one by itself.
 */

import { expect, it } from "vitest";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { replayReport } from "./placedCallbacks";
import { PlacedSession, type PlacedSessionLink } from "./placedSession";

const STEPS = [
  "turn starts",
  "turn ends",
  "report arrives",
  "report replayed",
  "client carries on",
  "client stops",
  "idle answer",
] as const;
type Step = (typeof STEPS)[number];
const LONGEST = 6;

const link: PlacedSessionLink = {
  task: "t-1",
  backend: "pi",
  recordDir: "/tmp/t-1",
  callbacks: undefined,
  order: async () => ({ turn: 1 }) as never,
  inReach: () => true,
  takesIdleLetGo: () => true,
  takesFirstSteer: () => false,
  takesBackgroundCommands: () => false,
  copy: async () => {},
  interrupted: () => "interrupted",
  unheard: () => "unheard",
  released: () => {},
};

/** The first way `steps` breaks the rule, if any. */
async function broken(steps: readonly Step[]): Promise<string | undefined> {
  const session = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, {
    sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
    backend: "pi",
    controlProfile: CLAUDE_CONTROL_PROFILE,
    streaming: false,
  });
  // Whether the home's crew holds a turn: what the session's boundaries say, and
  // a report the computer asks it to take opens one (`recordReportFromSession`).
  let open = false;
  session.subscribe((event) => {
    if (event.type === "continuation_started") open = true;
    if (event.type === "continuation_ended") open = false;
  });
  let turn = 0;
  let running = false;
  for (const step of [...steps, "idle answer" as const]) {
    const before = open;
    if (step === "turn starts" && !running) {
      running = true;
      turn += 1;
      await session.take({ type: "turn_started", turn, orderId: `order:${turn}` });
    } else if (step === "turn ends" && running) {
      running = false;
      await session.take({ type: "turn_ended", turn, outcome: "done", undelivered: [] });
    } else if (step === "report arrives") {
      open = true;
      session.followLateReport();
    } else if (step === "report replayed") {
      open = true;
      session.followReport();
    } else if (step === "client carries on") {
      await session.take({ type: "continuation_started" });
    } else if (step === "client stops") {
      await session.take({ type: "continuation_ended" });
    } else if (step === "idle answer") {
      await session.endedThere();
      running = false;
      if (open || session.isStreaming()) return "a turn stayed open after the idle answer";
    }
    if (step.startsWith("report") && before && !open) return "a report ended a turn";
  }
  return undefined;
}

it(`leaves no turn open after an idle answer, in every order of up to ${LONGEST} events`, async () => {
  const failures: string[] = [];
  let orders: Step[][] = [[]];
  for (let length = 1; length <= LONGEST; length++) {
    orders = orders.flatMap((order) => STEPS.map((step) => [...order, step]));
    for (const order of orders) {
      const why = await broken(order);
      if (why) failures.push(`${order.join(", ")}: ${why}`);
      if (failures.length === 3) break;
    }
    if (failures.length) break;
  }
  expect(failures).toEqual([]);
});

// The replay's question settled by a test: a report replayed after a home
// restart follows its boundary only when the turn it opened is still open
// (Claude with background work). One ended at once stays ended, so neither a
// terminal event nor an idle answer is waited for and isStreaming() is false.
it("follows a replayed report only when its turn is still left open", async () => {
  for (const leftOpen of [false, true]) {
    let busy = false;
    const session = new PlacedSession(
      {
        ...link,
        callbacks: {
          onReport: () => {
            busy = leftOpen;
            return "Reported.";
          },
        },
      },
      CLAUDE_CONTROL_PROFILE,
      {
        sessionId: "0f3a2c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b",
        backend: "pi",
        controlProfile: CLAUDE_CONTROL_PROFILE,
        streaming: false,
      },
    );
    await session.take({ type: "turn_started", turn: 1, orderId: "order:1" });
    await session.take({ type: "turn_ended", turn: 1, outcome: "done", undelivered: [] });
    expect(session.isStreaming()).toBe(false);
    const replayed: (number | undefined)[] = [];
    await replayReport(
      session,
      {
        callId: "report-1",
        channel: "inf:work:report",
        after: 2,
        report: { text: "Finished.", heard: 3 },
      },
      "t-1",
      { reportLeftOpen: () => busy, reportReplayed: (_task, heard) => replayed.push(heard) },
    );
    expect(session.isStreaming()).toBe(leftOpen);
    expect(replayed).toEqual([3]);
  }
});
