import { describe, expect, it } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  FILING_PRIORITIES,
  type FilingPriority,
  filedPriority,
  firstmateReadsFiling,
} from "../tasks/filingPriority";
import { type ReportSortFacts, sortReport } from "./reportSort";
import { filedFacts } from "./reportSorting";

fakeCrewTimersEachTest();

/**
 * INF-17646's plan, part followup-priority, checked over every case up to a
 * bound: a high filing always wakes the first mate, a normal one alone never
 * does, and an unsafe data reader never files high. A turn here is each task
 * priority, a reader or not, with every list of up to two filings, reported
 * with every set of up to three of the facts the report's sort reads.
 */

const READER = { kind: "research", deliverable: "answer", unsafe_data_reader: true } as const;
/** Urgent, high, normal, low and none, as a task's record numbers them. */
const ORIGIN_PRIORITIES = [0, 1, 2, 3, 4];
type Origin = Parameters<typeof filedPriority>[0] & { reader: boolean };
const ORIGINS = ORIGIN_PRIORITIES.flatMap((priority): Origin[] => [
  { priority, reader: false, shape: null },
  { priority, reader: true, shape: READER },
]);

type Filing = { asked?: FilingPriority; blocksOrigin: boolean };
const FILINGS: Filing[] = [undefined, ...FILING_PRIORITIES].flatMap((asked) =>
  [false, true].map((blocksOrigin) => ({ ...(asked ? { asked } : {}), blocksOrigin })),
);
const TURNS: Filing[][] = [
  ...FILINGS.map((one) => [one]),
  ...FILINGS.flatMap((one) => FILINGS.map((two) => [one, two])),
];

/** Each fact beside the filings that can change a report's sort, at the value that turns it on. */
const FACTS = {
  threadAwaitingAuthor: true,
  threadReworking: true,
  decisionCardOpen: true,
  captainAside: true,
  answerReady: true,
  captainWait: true,
  finishedCardUp: true,
  finishedNoCard: true,
  askedFirstmate: true,
  browserWithCaptain: true,
  captainGateOwed: true,
  deliverable: true,
  jobsRunning: true,
  pendingSettle: true,
  timedWait: true,
  checksWatched: true,
  mergeInLine: true,
  accountHeld: true,
  outOfReach: true,
  waitsOnUnstarted: true,
  waitsOnUnderway: true,
  waitsOnStopped: true,
  reviewOpen: true,
  proofUnread: { head: "a".repeat(40), evidenceRevision: 1 },
  carefulUnreviewed: { head: "a".repeat(40) },
  unstartedReview: { key: "SCR-9", id: "9" },
  inBacklog: true,
  putOff: "wait",
  recovery: true,
  finished: true,
  answerHeard: true,
  needsFirstmate: true,
  waitedOn: true,
  closingText: true,
  reviewReread: true,
  checkBack: true,
  workObservable: true,
  internalStep: true,
  programPart: true,
} as unknown as Required<Omit<ReportSortFacts, "filedFollowups" | "filedToRead">>;

const NOTHING = {
  threadAwaitingAuthor: false,
  decisionCardOpen: false,
  captainGateOwed: false,
  jobsRunning: false,
  deliverable: false,
  pendingSettle: false,
  timedWait: false,
  checksWatched: false,
  accountHeld: false,
  waitsOnUnstarted: false,
  workObservable: false,
};

type Situation = { name: string; facts: Omit<ReportSortFacts, "filedFollowups"> };
function situations(most: number): Situation[] {
  const all: Situation[] = [];
  const names = Object.keys(FACTS) as (keyof typeof FACTS)[];
  const add = (from: number, picked: (keyof typeof FACTS)[]) => {
    const on = Object.fromEntries(picked.map((name) => [name, FACTS[name]]));
    all.push({ name: picked.join(" + ") || "nothing else", facts: { ...NOTHING, ...on } });
    if (picked.length === most) return;
    for (let next = from; next < names.length; next += 1)
      add(next + 1, [...picked, names[next] as keyof typeof FACTS]);
  };
  add(0, []);
  return all;
}
const SITUATIONS = situations(3);

/** What a turn's filings are saved as, with the host's own rules. */
function saved(origin: Origin, turn: Filing[]) {
  return turn.map((filing, at) => {
    const priority = filedPriority(origin, filing);
    return {
      key: `SCR-${at + 2}`,
      title: "Exports lose the last page",
      blocks: filing.blocksOrigin,
      priority,
      read: firstmateReadsFiling(priority, origin),
    };
  });
}

/** The plan's words for a filing at high or above: asked for, or holding its own task up. */
const serious = (filing: Filing) => filing.asked === "high" || filing.blocksOrigin;

describe("which filings wake the first mate", () => {
  it("saves a filing at the priority the plan gives it, and never a reader's above normal", () => {
    for (const origin of ORIGINS)
      for (const filing of FILINGS) {
        const expected = origin.reader
          ? 2
          : filing.blocksOrigin
            ? origin.priority === 0
              ? 0
              : 1
            : filing.asked === "high"
              ? 1
              : 2;
        expect(filedPriority(origin, filing), JSON.stringify({ origin, filing })).toBe(expected);
      }
  });

  it("wakes for every turn that filed a high one or came from a reader, whatever else is true", () => {
    const quiet: string[] = [];
    let tried = 0;
    for (const origin of ORIGINS)
      for (const turn of TURNS) {
        if (!origin.reader && !turn.some(serious)) continue;
        const filed = filedFacts(saved(origin, turn));
        for (const { name, facts } of SITUATIONS) {
          tried += 1;
          if (!sortReport({ ...facts, ...filed }).wake)
            quiet.push(`${JSON.stringify({ origin, turn })}: ${name}`);
        }
      }
    expect(quiet.slice(0, 5)).toEqual([]);
    expect(tried).toBeGreaterThan(1_000_000);
  });

  it("sorts a report whose filings are all normal exactly as one that filed nothing", () => {
    const changed: string[] = [];
    let tried = 0;
    for (const origin of ORIGINS.filter((each) => !each.reader))
      for (const turn of TURNS.filter((each) => !each.some(serious))) {
        const filed = filedFacts(saved(origin, turn));
        for (const { name, facts } of SITUATIONS) {
          tried += 1;
          const without = sortReport({ ...facts, filedFollowups: false });
          const sorted = sortReport({ ...facts, ...filed });
          if (sorted.rule !== without.rule || sorted.wake !== without.wake) changed.push(name);
        }
      }
    expect(changed.slice(0, 5)).toEqual([]);
    expect(tried).toBeGreaterThan(100_000);
  });
});

/** A crewmate's own question to the captain, which holds the task's turn for them. */
const PICK_A_COURSE = {
  title: "Pick a course",
  body: "<p>Pick the course to take.</p><p>Both keep the crew on schedule.</p>",
  actions: [
    { id: "hold", label: "Hold course" },
    { id: "change", label: "Plot new course", default: true },
  ],
};

describe("a crewmate's filings at its report", () => {
  async function reportedTask(crewmate: FakeCrewmate, extras: SetupExtras = {}) {
    const harness = setup(crewmate, extras);
    const { taskId } = await harness.supervisor.intake.commission({
      title: "Job",
      intent: intentOf("Start"),
    });
    await tick();
    return { ...harness, taskId };
  }

  async function report(crewmate: FakeCrewmate, taskId: string, text: string) {
    crewmate.emit({ type: "assistant_delta", taskId, text });
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
  }

  const reportWakes = (ops: string[]) => ops.filter((line) => line.includes("reported on task"));

  // INF-17646's plan, part followup-priority: the captain found that judging
  // every filing put too much on the first mate, so only a serious one wakes.
  it("wakes for a high follow-up a report filed past a running job, an open card and an unanswered reply", async () => {
    const crewmate = fakeCrewmate();
    const { supervisor, ops, sorts, specs, taskId } = await reportedTask(crewmate, {
      hasRunningJobs: () => true,
    });
    const fileHigh = (title: string) =>
      specs[0]?.onFollowup?.({
        title,
        goal: "Export keeps every page.",
        why: "The person loses the last page of each export.",
        priority: "high",
      });
    fileHigh("Exports lose the last page");
    await report(crewmate, taskId, "Filed one thing; still building.");
    expect(reportWakes(ops)).toHaveLength(1);
    expect(reportWakes(ops)[0]).toContain('"Exports lose the last page" (high priority,');
    expect(sorts.at(-1)).toEqual({ taskId, verdict: "captain", rule: "filed-followups" });

    await supervisor.steer.steerCrewmate(taskId, "go on");
    await tick();
    specs[0]?.onCard?.(PICK_A_COURSE);
    await tick();
    fileHigh("Exports crash on an empty chart");
    await report(crewmate, taskId, "Filed another; waiting on your pick.");
    expect(reportWakes(ops)).toHaveLength(2);
    expect(sorts.at(-1)?.rule).toBe("filed-followups");

    const card = supervisor.cards.snapshot().find((entry) => entry.taskId === taskId);
    supervisor.cardActions.replyToCard(card?.id ?? "", "Which course is shorter?");
    await tick();
    fileHigh("Exports open the wrong folder");
    await report(crewmate, taskId, "Filed a third.");
    expect(reportWakes(ops)).toHaveLength(3);
    expect(sorts.at(-1)?.rule).toBe("filed-followups");
  });

  it("never wakes for a normal follow-up alone, and lists it with its priority in a wake another reason makes", async () => {
    const crewmate = fakeCrewmate();
    let running = true;
    const { supervisor, ops, sorts, specs, taskId } = await reportedTask(crewmate, {
      hasRunningJobs: () => running,
    });
    const fileNormal = () =>
      specs[0]?.onFollowup?.({
        title: "Tidy the export names",
        goal: "Each name holds the date once.",
        why: "The names repeat the date.",
      });
    fileNormal();
    await report(crewmate, taskId, "Filed one thing; still building.");
    expect(reportWakes(ops)).toEqual([]);
    expect(sorts.at(-1)).toEqual({ taskId, verdict: "routine", rule: "still-moving" });

    running = false;
    await supervisor.steer.steerCrewmate(taskId, "go on");
    await tick();
    fileNormal();
    await report(crewmate, taskId, "Nothing else runs.");
    expect(sorts.at(-1)?.rule).toBe("stopped");
    expect(reportWakes(ops)).toHaveLength(1);
    expect(reportWakes(ops)[0]).toContain(
      '"Tidy the export names" (normal priority, not blocking)',
    );
  });

  it("sends no second wake for a normal follow-up filed after the relay that already woke the first mate", async () => {
    const crewmate = fakeCrewmate();
    const { ops, specs, taskId } = await reportedTask(crewmate);
    const relay = "The plan is approved by reply; the build can start.";
    specs[0]?.onReport?.(relay, undefined, { needsFirstmate: "Start the approved build." });
    expect(reportWakes(ops)).toHaveLength(1);
    specs[0]?.onFollowup?.({
      title: "Tidy the export names",
      goal: "One date.",
      why: "Two dates.",
    });
    crewmate.emit({ type: "turn_end", taskId });
    crewmate.finishPrompt();
    await tick();
    expect(reportWakes(ops)).toHaveLength(1);
  });
});
