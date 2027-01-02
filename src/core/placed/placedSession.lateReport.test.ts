/**
 * Upstream issue #1852: a report that reached the home after its turn had
 * ended on another computer opened a turn that no answer from that computer
 * could end. The rule, checked over every order of events up to the bound:
 * once the computer answers that nothing works there, with every event taken,
 * no turn stays open on the home; and a report never ends one by itself.
 */

import type { PlacedState } from "@shared/work";
import { expect, it } from "vitest";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import type { SessionEvent } from "../session/session";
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

// A kept report is replayed while its turn's end has not been heard here, so
// the boundary is followed before the report is given again, as `main` does:
// following after the callback would let the report open a turn that ends at
// once and let the real end that comes next open a second one, whose closing
// words replace the report (`placedLostPlace.test.ts`, "keeps the report of a
// turn that ended").
it("follows a replayed report before giving it again", async () => {
  let streamingWhileGiven = false;
  const session: PlacedSession = new PlacedSession(
    {
      ...link,
      callbacks: {
        onReport: () => {
          streamingWhileGiven = session.isStreaming();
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
    { reportReplayed: (_task, heard) => replayed.push(heard) },
  );
  expect(streamingWhileGiven).toBe(true);
  expect(session.isStreaming()).toBe(true);
  expect(replayed).toEqual([3]);
  // The end of the turn the report came from takes that boundary with it.
  await session.take({ type: "turn_ended", turn: 2, outcome: "done", undelivered: [] });
  expect(session.isStreaming()).toBe(false);
});

// A `found` continuation (`docs/helper/which-turn-runs-there.md`: the roster says the conversation
// works with no turn named yet) and a late report both live in `continuing`. Our report hooks
// must read only report boundaries, and an idle answer must not tell a found continuation that
// an end was lost. Driven through the public interface so a shared field read wrongly shows here.
it("keeps a found continuation apart from a late report though both share one field", async () => {
  const state: PlacedState = {
    sessionId: "6f1b9c4d-2a3e-4f5b-8c7d-9e0f1a2b3c4d",
    backend: "claude",
    controlProfile: CLAUDE_CONTROL_PROFILE,
    streaming: true,
  };
  const watched = () => {
    const session = new PlacedSession(link, CLAUDE_CONTROL_PROFILE, {
      sessionId: "6f1b9c4d-2a3e-4f5b-8c7d-9e0f1a2b3c4d",
      backend: "claude",
      controlProfile: CLAUDE_CONTROL_PROFILE,
      streaming: false,
    });
    const ended: SessionEvent[] = [];
    session.subscribe((event) => {
      if (event.type === "continuation_ended") ended.push(event);
    });
    return { session, ended };
  };

  const found = watched();
  found.session.adopt({ state }, true);
  expect(found.session.isStreaming()).toBe(true);
  // Not a report boundary: stopping a report leaves it streaming and an immediate report end
  // leaves it to its own end.
  expect(found.session.followingOnlyReport()).toBe(false);
  found.session.stopFollowingReport();
  expect(found.session.isStreaming()).toBe(true);
  // A late report arriving while it is found work does not turn it into a report.
  found.session.followLateReport();
  expect(found.session.followingOnlyReport()).toBe(false);
  found.session.stopFollowingReport();
  await found.session.endedThere();
  expect(found.session.isStreaming()).toBe(false);
  expect(found.ended).toEqual([{ type: "continuation_ended", unheard: true }]);

  const late = watched();
  late.session.followLateReport();
  expect(late.session.followingOnlyReport()).toBe(true);
  // The roster saying the conversation streams does not add a found continuation to a report.
  late.session.adopt({ state }, true);
  expect(late.session.followingOnlyReport()).toBe(true);
  expect(late.session.isStreaming()).toBe(true);
  await late.session.endedThere();
  expect(late.session.isStreaming()).toBe(false);
  // The turn the late report came from lost no end: its idle answer says none was lost.
  expect(late.ended).toEqual([{ type: "continuation_ended" }]);
});
