import type { LiveValidationInput } from "../../../src/shared/liveValidation";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { providerMessages, sinceLastUser } from "../providerRequest";
import { evidenceFolder } from "./evidenceFolder";

/**
 * INF-18616, the approved plan's part "one card lists and approves several
 * checks" (#1331): a card's words named several checks that need the
 * captain's yes while its request held one, so the kept yes covered one. The
 * crewmate here plans four such checks and asks about them on one card in
 * one of three ways: one planned check alone, one of the four under words
 * that name three, or three of the four as a list. Once the list is
 * answered it names that yes for the check it left out and for the one the
 * captain unticked, records a passing run of the one left out, then reports
 * what the app answered each time, its card's answer included.
 */
export const ONE_CHECK_MARKER = "one check asked alone";
export const ONE_OF_FOUR_MARKER = "one of four checks asked";
export const CHECK_LIST_MARKER = "three of four checks asked";
export const ONE_CHECK_TITLE = "May I read one bill with Claude?";
export const ONE_OF_FOUR_TITLE = "May I run the checks that use your accounts?";
export const CHECK_LIST_TITLE = "May I run these three checks?";
export const CHECK_APPROVE = { id: "approve-checks", label: "Approve" };
export const CHECK_HOLD = { id: "hold-checks", label: "Not now" };
export const CHECK_ANSWERS_LEAD = "What the kept yes covered:";

type PlannedCheck = { id: string; action: string; resources: string; cost: string };
export const CLAUDE_CHECK: PlannedCheck = {
  id: "claude-bill",
  action: "Read one scanned bill with Claude",
  resources: "Your Claude sign-in, for one model turn",
  cost: "One turn of your Claude plan, about a minute",
};
export const CODEX_CHECK: PlannedCheck = {
  id: "codex-bill",
  action: "Read the same bill with Codex",
  resources: "Your Codex sign-in, for one model turn",
  cost: "One turn of your Codex plan, about a minute",
};
export const TARIFF_CHECK: PlannedCheck = {
  id: "tariff-prices",
  action: "Look up ten prices in the live tariff service",
  resources: "Your tariff service key",
  cost: "Ten lookups, about 5 cents",
};
export const METER_CHECK: PlannedCheck = {
  id: "meter-export",
  action: "Export last month's readings from your live meter account",
  resources: "Your meter account, signed in through the app",
  cost: "One export; it changes nothing on the account",
};
const FOUR = [CLAUDE_CHECK, CODEX_CHECK, TARIFF_CHECK, METER_CHECK];
/** The list the captain is shown; the meter check is planned and left out of it. */
export const LISTED_CHECKS = [CLAUDE_CHECK, CODEX_CHECK, TARIFF_CHECK];

const record = (text: string, validation: LiveValidationInput): ScriptedCall => ({
  name: "report",
  args: { text, validation },
});
const askFor = (head: string, check: PlannedCheck, id: string, allowance?: string) =>
  record(`${check.action}: that check needs your yes.`, {
    kind: "request",
    request: { kind: "check", id, head, scenario: check.id, ...(allowance ? { allowance } : {}) },
  });

/** A passing run of the check no yes lists, which the app must refuse. */
const passedUnasked = (head: string, proof: string): ScriptedCall =>
  record("The export ran.", {
    kind: "run",
    id: "export-run",
    head,
    scenarioRevision: 1,
    completion: "complete",
    verdict: "inconclusive",
    reason: "Only the export ran.",
    observations: FOUR.map(({ id }) =>
      id === METER_CHECK.id
        ? {
            scenario: id,
            result: "pass",
            live: true,
            actual: "The export held last month's readings.",
            evidence: ["export"],
            standIns: [],
            unproven: [],
            attempted: [],
          }
        : {
            scenario: id,
            result: "untested",
            live: false,
            actual: "Not run.",
            evidence: [],
            standIns: [],
            unproven: ["The real service"],
            attempted: ["The export alone"],
            reason: "Only the export ran.",
          },
    ),
    evidence: [{ id: "export", path: proof, description: "The export's first lines" }],
  });

function steps(
  head: string,
  asked: { planned: PlannedCheck[]; checks: PlannedCheck[]; title: string; body: string },
): ScriptedCall[] {
  const [first, ...rest] = asked.checks.map((check) => `ask-${check.id}`);
  return [
    record("These checks run against the real services.", {
      kind: "plan",
      previousRevision: 0,
      reason: "You asked for the meter reader to work with the real services.",
      scenarios: asked.planned.map((check) => ({
        ...check,
        source: "Show the meter reader works with the real services.",
        importance: "required",
        expected: "It returns the reading printed on the bill.",
        adverse: "A stand-in service would not show the real answer.",
        environment: "The meter reader, run from its working copy",
        signal: "The run's transcript holds the reading.",
        boundary: "The real service",
        observedBy: "The meter reader's own command",
      })),
    }),
    ...asked.checks.map((check) => askFor(head, check, `ask-${check.id}`)),
    {
      name: "emit_card",
      args: {
        title: asked.title,
        body: asked.body,
        validation_request: {
          request: first,
          action: CHECK_APPROVE.id,
          ...(rest.length ? { checks: rest } : {}),
        },
        actions: [{ ...CHECK_APPROVE, default: true }, CHECK_HOLD],
      },
    },
  ];
}

const ASKS = {
  [ONE_CHECK_MARKER]: {
    planned: [CLAUDE_CHECK],
    checks: [CLAUDE_CHECK],
    title: ONE_CHECK_TITLE,
    body: "<p>You asked for the meter reader to work with the real services. This check reads one bill with your own Claude plan.</p>",
  },
  [ONE_OF_FOUR_MARKER]: {
    planned: FOUR,
    checks: [CLAUDE_CHECK],
    title: ONE_OF_FOUR_TITLE,
    body: "<p>You asked for the meter reader to work with the real services. I need your yes to read a bill with Claude, read it with Codex and look up ten prices.</p>",
  },
  [CHECK_LIST_MARKER]: {
    planned: FOUR,
    checks: LISTED_CHECKS,
    title: CHECK_LIST_TITLE,
    body: "<p>You asked for the meter reader to work with the real services. Each check below reaches one of them.</p>",
  },
};

export const checkListCard: Scenario =
  () =>
  ({ isFirstmate, wantsStream, body }) => {
    if (!wantsStream || isFirstmate) return undefined;
    const turn = sinceLastUser(body);
    const messages = providerMessages(body);
    const head = messages
      .filter((message) => message.role === "tool")
      .map((message) => message.text.match(/\b[0-9a-f]{40}\b/)?.[0])
      .find(Boolean);
    const asked = Object.entries(ASKS).find(([marker]) => turn.user.includes(marker))?.[1];
    if (asked) {
      if (!turn.results.length)
        return { calls: [{ name: "bash", args: { command: "git rev-parse HEAD" } }] };
      if (!head) throw new Error("The scripted crewmate needs its working copy's commit.");
      const next = steps(head, asked)[turn.results.length - 1];
      return next ? { calls: [next] } : { text: "The checks wait on your answer." };
    }
    // The captain's answer to the list starts this turn.
    if (!turn.user.includes(CHECK_LIST_TITLE) || !head) return undefined;
    const card = messages
      .filter((message) => message.role === "tool")
      .map((message) => message.text.match(/\bcard-[\w-]+/)?.[0])
      .find(Boolean);
    if (!card) throw new Error("The scripted crewmate needs its card's id.");
    const evidence = evidenceFolder(body);
    const proof = `${evidence}/export.txt`;
    const after = [
      askFor(head, METER_CHECK, "meter-from-yes", card),
      askFor(head, CODEX_CHECK, "codex-from-yes", card),
      {
        name: "bash",
        args: { command: `mkdir -p '${evidence}' && printf 'kWh 412\\n' > '${proof}'` },
      },
      passedUnasked(head, proof),
    ];
    const next = after[turn.results.length];
    if (next) return { calls: [next] };
    if (turn.results.length === after.length) {
      // The rest of the card's answer is other notices; a report's words are cut past a length.
      const leftOut = messages
        .filter((message) => message.role === "tool" && message.text.includes(card))
        .map((message) => message.text.match(/Not in this ask.*?\. /)?.[0])
        .find(Boolean);
      return {
        calls: [
          {
            name: "report",
            args: { text: `${CHECK_ANSWERS_LEAD} ${[leftOut, ...turn.results].join(" | ")}` },
          },
        ],
      };
    }
    return { text: "I will ask about the export on a new card." };
  };
