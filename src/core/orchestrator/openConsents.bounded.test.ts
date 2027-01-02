/**
 * What an agent is told of each consent a task asks for, over every way one
 * and two of them can stand (outside request #4042). The rules: a consent
 * reads as the captain's yes exactly when their own click gave it and it
 * still stands; and every first mate line to the task's crewmate names
 * exactly the consents the captain has not answered, each one, and no other.
 *
 * Bound: one consent of each kind - a card's marked yes, a validation effect,
 * a live-proof gap and a check's approval - left unasked where its kind
 * records a request first, asked and left open, set aside, answered yes or
 * no, put off, a marked yes pressed by the card's own script, taken off its card, closed by
 * its crewmate or by the app, and a marked yes or a check's taken back; then every pair
 * of those ends on two effects. Every case goes through the crew's and the
 * captain's own doors and is read back through the task read, the card read
 * and the words the crewmate's next turn is served.
 */
import type { ValidationScenario } from "@shared/liveValidation";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedProject } from "../workspace/seedProject";
import type { CardRead } from "./cardThreads";

fakeCrewTimersEachTest();

/** Each way a consent can end: what the rule says of it, who gave it that, and whether it still waits for the captain. */
const ENDS = {
  unasked: ["unasked", "nobody yet", true],
  open: ["waiting", "nobody yet", true],
  aside: ["waiting", "nobody yet", true],
  yes: ["yes", "captain", false],
  no: ["declined", "captain", false],
  later: ["put-off", "captain", true],
  script: ["withdrawn", "crewmate", true],
  note: ["withdrawn", "crewmate", true],
  "crewmate's close": ["withdrawn", "crewmate", true],
  "app's close": ["withdrawn", "app", true],
  "taken back": ["taken-back", "captain", false],
} as const;
type End = keyof typeof ENDS;
type Kind = "marked" | "effect" | "gap" | "check";
type Consent = { kind: Kind; end: End };

/** The ends a kind can reach: a marked yes is its card, so it never waits unasked and a closed or emptied card ends it. The app refuses a script's press of a validation card's yes. */
const endsOf = (kind: Kind): End[] =>
  (Object.keys(ENDS) as End[]).filter((end) => {
    if (end === "taken back") return kind === "marked" || kind === "check";
    if (end === "script") return kind === "marked";
    return kind !== "marked" || (end !== "unasked" && end !== "note");
  });
const waits = ({ kind, end }: Consent) =>
  ENDS[end][2] && (kind !== "marked" || ENDS[end][0] !== "withdrawn");
/** These consents as they end: the app closes every card of a task still up, an earlier one included. */
const ended = (consents: readonly Consent[]): Consent[] =>
  consents.map((consent, at) =>
    ["open", "aside", "note"].includes(consent.end) &&
    consents.slice(at + 1).some((later) => later.end === "app's close")
      ? { ...consent, end: "app's close" }
      : consent,
  );

const EACH = (["marked", "effect", "gap", "check"] as const).flatMap((kind) =>
  endsOf(kind).map((end): Consent[] => [{ kind, end }]),
);
const PAIRS = endsOf("effect").map((first) =>
  endsOf("effect").map((second): Consent[] => [
    { kind: "effect", end: first },
    { kind: "effect", end: second },
  ]),
);

const HEAD = "a".repeat(40);
const LINE = "Go on with the steps you were told of.";
const scenarioOf = ({ kind }: Consent, at: number): ValidationScenario => ({
  id: `step-${at}`,
  source: "Run the steps the task names.",
  importance: "required",
  action: `Step ${at} of the work`,
  expected: "The step ends once.",
  adverse: "It starts twice.",
  environment: "The person's own host",
  signal: "One line in the log",
  boundary: "The person's own host",
  ...(kind === "check" ? { resources: "The person's own host", cost: "One run" } : {}),
  ...(kind === "gap" ? {} : { observedBy: "A run by hand" }),
});
const requestOf = ({ kind }: Consent, at: number) => {
  const base = { id: `ask-${at}`, head: HEAD, scenario: `step-${at}` };
  if (kind === "check") return { ...base, kind };
  if (kind === "gap")
    return {
      ...base,
      kind,
      planned: true,
      missingCapability: "A second host",
      reason: "No run reaches it.",
      alternatives: [{ attempted: "One host", result: "It proves half." }],
      remedies: ["Accept the gap, or keep the change held."],
    };
  return {
    ...base,
    kind: "effect" as const,
    action: `Step ${at} of the work`,
    destination: "The person's own host",
    audience: "Everyone on it",
    visibility: "others" as const,
    persistent: true,
    purpose: "Finish the work.",
    lastingEffects: "What it writes stays.",
    cleanup: "None",
    access: "The person's own access",
    preChange: true,
    prerequisitePublication: false,
  };
};

async function played(consents: readonly Consent[]) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate);
  seedProject(h.db, {
    id: "steps",
    name: "steps",
    path: scratchDir("infinitary-steps-"),
    origin: "https://github.com/octo/steps.git",
    delivery: "direct-pr",
  });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Run the steps",
    intent: intentOf("run the steps"),
    repoId: "steps",
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1), { interval: 1 });
  vi.mocked(h.workspace.branchHead).mockResolvedValue(HEAD);
  vi.mocked(h.workspace.reviewChangedFiles).mockResolvedValue([]);
  const spec = h.specs[0];
  if (!spec?.onCard || !spec.onCloseCard || !spec.onReport)
    throw new Error("the crewmate has no doors");
  await spec.onReport("The plan.", undefined, {
    validation: {
      kind: "plan",
      previousRevision: 0,
      reason: "The steps need answers.",
      scenarios: consents.map(scenarioOf),
    },
  });
  const ids: (string | undefined)[] = [];
  for (const [at, consent] of consents.entries()) {
    vi.setSystemTime(Date.now() + 60_000);
    if (at > 0) await h.supervisor.steer.steerCrewmate(taskId, "Ask the next one.");
    const { kind, end } = consent;
    if (kind !== "marked")
      await spec.onReport("The ask.", undefined, {
        validation: { kind: "request", request: requestOf(consent, at) },
      });
    if (end === "unasked") {
      ids.push(undefined);
      await endTurn(crewmate, taskId, "The step waits.");
      continue;
    }
    const card = {
      id: `step-${at}`,
      title: `Take step ${at}?`,
      body: "<p>Nothing runs before you answer.</p>",
      actions: [
        { id: "yes", label: "Take it", default: true },
        { id: "no", label: "Not now" },
        { id: "later", label: "Not until I ask", until: { kind: "word" as const } },
      ],
      ...(kind === "marked"
        ? { allows: { action: "yes", covers: `Step ${at} of the work` } }
        : { validationDecision: { request: `ask-${at}`, action: "yes" } }),
    };
    await spec.onCard(card);
    if (end === "note")
      await spec.onCard({ id: card.id, title: "Noted", body: "<p>Noted.</p>", actions: [] });
    await endTurn(crewmate, taskId, "The step waits on your answer.");
    vi.setSystemTime(Date.now() + 60_000);
    const id = `card-${taskId}-${card.id}`;
    ids.push(id);
    const up = h.supervisor.cards.get(id);
    if (!up) throw new Error(`the ask did not go up: ${JSON.stringify(consent)}`);
    if (end === "script") h.supervisor.cardActions.act(id, "yes", "frame");
    else if (end === "aside") h.supervisor.cards.dismiss(up);
    else if (end === "crewmate's close")
      await spec.onCloseCard({ cardId: id, reason: "Not needed." });
    else if (end === "app's close") h.supervisor.cards.retireTaskCards(taskId, "the work changed");
    else if (end === "taken back") h.supervisor.cardActions.act(id, "yes", "chrome");
    else if (end !== "open" && end !== "note") h.supervisor.cardActions.act(id, end, "chrome");
    await tick();
    if (end === "taken back") h.supervisor.overrides.withdrawAllowance(taskId, id);
    if (["yes", "no", "taken back"].includes(end))
      await endTurn(crewmate, taskId, "I read the answer.");
  }
  const key = h.tasks.get(taskId)?.key ?? taskId;
  const row = (await spec.onQueryTasks?.({ key }))?.rows[0];
  const reads = await Promise.all(
    ids.map(async (id) =>
      id === undefined ? undefined : (JSON.parse((await spec.onReadCard?.(id)) ?? "") as CardRead),
    ),
  );
  await h.supervisor.steer.steerCrewmate(taskId, LINE);
  await tick();
  // A choice that left its turn running reads the line in the middle of it.
  const served = [
    ...crewmate.promptCalls,
    ...crewmate.steer.mock.calls.map(([text]) => String(text)),
  ];
  return { row, reads, ids, line: served.findLast((text) => text.includes(LINE)) ?? "" };
}

async function holds(consents: readonly Consent[]) {
  const told = JSON.stringify(consents);
  const { row, reads, ids, line } = await played(consents);
  const rule = ended(consents);
  const named = line.split("\n").filter((text) => text.startsWith("- "));
  for (const [at, consent] of rule.entries()) {
    const [state, by] = ENDS[consent.end];
    const standing = row?.consents?.find((one) =>
      ids[at] ? one.card === ids[at] : one.request === `ask-${at}`,
    );
    expect([told, at, standing?.state, standing?.by]).toEqual([told, at, state, by]);
    const card = reads[at];
    if (card) expect([told, card.consent]).toEqual([told, standing]);
    for (const words of [standing?.words, ...(card ? [card.body] : [])]) {
      const saysYes = words?.includes("the app keeps that yes") === true;
      const saysNothing = words?.includes("allows nothing") === true;
      expect([told, at, saysYes, saysNothing]).toEqual([
        told,
        at,
        state === "yes",
        state !== "yes",
      ]);
    }
    const lines = named.filter((text) => text.includes(`Step ${at} of the work`));
    expect([told, at, lines.length]).toEqual([told, at, waits(consent) ? 1 : 0]);
  }
  const open = rule.filter(waits).length;
  expect([told, line.includes(LINE)]).toEqual([told, true]);
  expect([told, named.length]).toEqual([told, open]);
  expect([told, line.includes("On the record:")]).toEqual([told, open > 0]);
}

describe("each consent a task asks for, over every way it can stand", () => {
  it("covers each kind's ends and every pair of two effects' ends", () => {
    expect([EACH.length, PAIRS.flat().length]).toEqual([37, 81]);
  });

  it.each(EACH.map((consents) => [consents[0]?.kind, consents[0]?.end, consents] as const))(
    "reads a %s consent's %s as the record holds it",
    async (_kind, _end, consents) => holds(consents),
  );

  it.each(PAIRS.map((pairs) => [pairs[0]?.[0]?.end, pairs] as const))(
    "names exactly the unanswered ones of two, the first %s",
    async (_end, pairs) => {
      for (const consents of pairs) await holds(consents);
    },
  );
});
