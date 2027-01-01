import type { ComputerMove } from "@shared/placement";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { REVIEW_ADVICE_SOURCE } from "@shared/reviewAdvice";
import { CLOUD } from "@shared/runsIn";
import { expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import { movingOffLine } from "../tasks/movingOffLine";
import { ComputerMoveEligibility } from "./computerMoveEligibility";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";

// INF-17750, the captain on Dec 29, 2026: "Carry the review across: keeps its
// conversation". docs/helper/review-goes-along.md, and docs/heavy-runs.md,
// "A task that moves". Two rules, each over every case below:
//
// 1. A task's open review goes along with its move, holding it for nothing but a turn
//    of it under way, exactly when every open review of it passed the code at the
//    version it was assigned and waits for the live validation, with no question to the
//    first mate left unless it returned findings, no advice on its findings open, the
//    move not told its reviews cannot run where it goes, the move not leaving a
//    cloud sandbox, and no review of it still on its own move to where the task went
//    last; any other open review holds the move as before.
// 2. The move and the heavy-run line read that the same way: a move off a computer
//    lists the task as moving off its line exactly when it waits for none of its
//    reviews while they are idle, so a move never waits on its review while the
//    task's waiting runs leave the line, and never leaves them in while it does not.
//
// A bounded check: every combination of the dimensions below (2 * 2 * 3 * 2 * 2 * 2 *
// 2 * 5 * 2 * 2 = 3,840 cases), each read through the real `ComputerMoveEligibility` and
// `movingOffLine` over a task store standing in for the record. What should go along
// is worked out by hand from the rule's words, never read from `reviewFollows`.

const BUILDER = "builder";
const REVIEW = "review";
const READING = "reading";
const ADVICE = "advice";
const MINI = "mac-mini";
const ASSIGNED = "4f0c2a8e6b1d4c3e9a572d8f1e0b7c64a1b2c3d4";
const OTHER = "9a572d8f1e0b7c64a1b2c3d44f0c2a8e6b1d4c3e";

type Case = {
  /** An independent review of the builder, or an assessment of the review kind. */
  kind: "reads" | "assessment";
  assigned: boolean;
  passed: "none" | "assigned" | "older";
  asksFirstmate: boolean;
  builderFindings: boolean;
  adviceOpen: boolean;
  busy: boolean;
  /** Where the move stands: asked now with none on record, or waiting off a place. */
  move: "none" | "home" | "computer" | "review-stays" | "cloud";
  /** A second review of the builder, still reading. */
  secondReading: boolean;
  /** The review still on its own move to where the builder went last (`ComputerMove.follows`). */
  stillFollowing: boolean;
};

function* cases(): Generator<Case> {
  for (const kind of ["reads", "assessment"] as const)
    for (const assigned of [false, true])
      for (const passed of ["none", "assigned", "older"] as const)
        for (const asksFirstmate of [false, true])
          for (const builderFindings of [false, true])
            for (const adviceOpen of [false, true])
              for (const busy of [false, true])
                for (const move of ["none", "home", "computer", "review-stays", "cloud"] as const)
                  for (const secondReading of [false, true])
                    for (const stillFollowing of [false, true])
                      yield {
                        kind,
                        assigned,
                        passed,
                        asksFirstmate,
                        builderFindings,
                        adviceOpen,
                        busy,
                        move,
                        secondReading,
                        stillFollowing,
                      };
}

/** The rule's words, by hand: whether the case's reviews go along with its move. */
function goesAlong(c: Case): boolean {
  return (
    c.kind === "reads" &&
    c.assigned &&
    c.passed === "assigned" &&
    (c.builderFindings || !c.asksFirstmate) &&
    !c.adviceOpen &&
    c.move !== "review-stays" &&
    c.move !== "cloud" &&
    !c.secondReading &&
    !c.stillFollowing
  );
}

function fromOf(c: Case): string {
  if (c.move === "cloud") return CLOUD;
  return c.move === "home" ? RUNS_ON_THIS_MAC : MINI;
}

function world(c: Case) {
  const move: ComputerMove | undefined =
    c.move === "none"
      ? undefined
      : {
          from: fromOf(c),
          to: c.move === "home" ? MINI : RUNS_ON_THIS_MAC,
          by: "captain",
          at: 1,
          phase: "waiting",
          ...(c.move === "review-stays" ? { reviewStays: true as const } : {}),
        };
  const record = (id: string, more: Partial<TaskRecord>): TaskRecord =>
    ({ id, status: "active", closedAt: null, ...more }) as TaskRecord;
  const builder = record(BUILDER, {
    deviceId: c.move === "home" || c.move === "cloud" ? null : MINI,
    runsIn: c.move === "cloud" ? CLOUD : null,
    shape: move ? { computer_move: move } : {},
    delivery: c.builderFindings ? { reviewVerdict: "findings" } : {},
  } as Partial<TaskRecord>);
  const following: ComputerMove = {
    from: RUNS_ON_THIS_MAC,
    to: MINI,
    by: "captain",
    at: 1,
    phase: "waiting",
    follows: BUILDER,
  };
  const review = record(REVIEW, {
    parentId: BUILDER,
    shape: {
      ...(c.kind === "reads"
        ? { kind: "review" }
        : { kind: "review", kind_source: REVIEW_ADVICE_SOURCE }),
      ...(c.stillFollowing ? { computer_move: following } : {}),
    },
    delivery: {
      ...(c.assigned ? { headSha: ASSIGNED } : {}),
      ...(c.passed === "assigned" ? { passedHead: ASSIGNED } : {}),
      ...(c.passed === "older" ? { passedHead: OTHER } : {}),
    },
  } as Partial<TaskRecord>);
  const advice = record(ADVICE, {
    parentId: REVIEW,
    shape: { kind: "review", kind_source: REVIEW_ADVICE_SOURCE },
  } as Partial<TaskRecord>);
  const reading = record(READING, {
    parentId: BUILDER,
    shape: { kind: "review" },
    delivery: { headSha: ASSIGNED },
  } as Partial<TaskRecord>);
  const records = [
    builder,
    review,
    ...(c.adviceOpen ? [advice] : []),
    ...(c.secondReading ? [reading] : []),
  ];
  const children = (id: string) => records.filter((each) => each.parentId === id);
  const tasks = {
    get: (id: string) => records.find((each) => each.id === id),
    graph: { children, openChildren: children },
    lastReportEntries: (id: string) =>
      id === REVIEW && c.asksFirstmate
        ? [{ declared: { needsFirstmate: "Which account runs the proof?" } }]
        : [],
    keptUntilWrite: <T>(_key: string, read: () => T) => read(),
    movingOffComputer: (computerId: string) => (move && move.from === computerId ? [BUILDER] : []),
  };
  const eligibility = new ComputerMoveEligibility(
    { tasks, machines: { ready: () => true } } as unknown as CrewSupervisorOptions,
    {
      computerSaid: () => "Mac mini",
      now: () => 0,
      runtime: (id: string) =>
        c.busy && id === REVIEW
          ? ({ turn: { busy: true }, session: undefined } as never)
          : undefined,
      isPersonalTask: () => false,
      clientJobStart: () => undefined,
      clientTaskCount: () => 0,
      modelName: () => "",
      beingUpdated: () => false,
      waitsOnAwaySource: () => false,
      moveHoldsStay: () => false,
      laneHeld: () => false,
      switchingModel: () => false,
    },
  );
  return { eligibility, builder, tasks };
}

it("lets an idle review that passed the code go along with its move, and the line reads it the same way, in every case", () => {
  let count = 0;
  for (const c of cases()) {
    count++;
    const label = JSON.stringify(c);
    const { eligibility, builder } = world(c);
    const waits = eligibility.moveWouldWaitFor(BUILDER);
    const goes = goesAlong(c);
    // Rule 1: a review going along holds the move only for its turn under way.
    if (c.busy) expect(waits, label).not.toEqual([]);
    else expect(waits.length === 0, label).toBe(goes);
    const following = eligibility.followingReviews(builder).map((each) => each.id);
    expect(following, label).toEqual(goes ? [REVIEW] : []);
    // Rule 2: the line lists the task as moving exactly when its idle reviews hold nothing.
    if (c.move === "cloud" || c.move === "none") continue;
    const idleWaits = world({ ...c, busy: false }).eligibility.moveWouldWaitFor(BUILDER);
    const listed = movingOffLine(
      world(c).tasks as unknown as Parameters<typeof movingOffLine>[0],
      fromOf(c),
    );
    expect(listed.includes(BUILDER), label).toBe(idleWaits.length === 0);
  }
  expect(count).toBe(3840);
});
