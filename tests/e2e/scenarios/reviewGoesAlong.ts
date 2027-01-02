import { CONTEXT_CONTINUE_TEXT } from "../../../src/core/orchestrator/crewRenewals";
import { REVIEW_BRIEF_OPENING } from "../../../src/core/orchestrator/intentBrief";
import {
  carefulUnreviewedText,
  REVIEW_HANDOFF_NEXT,
} from "../../../src/core/orchestrator/reportWakes";
import { PERSONAL_WORKSPACE_NAME } from "../../../src/core/paths";
import type { ValidationScenario } from "../../../src/shared/liveValidation";
import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario, ScenarioAnswer, ScenarioRequest } from "../mockProvider";
import { contextRepos, sinceLastUser } from "../providerRequest";
import { evidenceFolder } from "./evidenceFolder";

/**
 * A Careful builder whose independent review passed the code and waits for
 * its live proof, moved to another computer (docs/helper/review-goes-along.md;
 * the captain: "Carry the review across: keeps its conversation"). The builder
 * plans one check, commits and reports; the first mate starts the review the
 * app's wake asks for, and the reviewer clears the code. On the proof handoff
 * the builder reports with a check-back, so nothing returns to the reviewer,
 * and waits. Once it moved, it runs its proof there and reports the run,
 * which reaches the review where it went.
 */
export const REVIEW_ALONG_MARKER = "review goes along";
export const REVIEW_ALONG_TITLE = `Fix the meter, ${REVIEW_ALONG_MARKER}`;
export const READY_REPORT = "The meter fix is committed and ready for its Careful review.";
export const PROOF_WAITS = "The meter proof runs once the task is on the Mac mini.";
export const MOVED_REPORT = "The meter proof ran on the Mac mini; the meter reads on time.";
export const REVIEWER_READ = "The builder's report on the Mac mini is read.";

const CHECK: ValidationScenario = {
  id: "meter-on-time",
  source: "The meter reads on time.",
  importance: "required",
  action: "Open the meter and read its first value.",
  expected: "The meter reads on the first paint.",
  adverse: "An empty meter on the first paint is a failure.",
  environment: "The meter page",
  signal: "The meter's first value.",
  boundary: "The meter page",
};
const ASSIGNMENT = /with kind review, head ([a-f0-9]{40}) and revision (\d+)/g;
const PROOF = REVIEW_HANDOFF_NEXT.proof;

export const reviewGoesAlong: Scenario = () => (request) => {
  if (!request.wantsStream) return undefined;
  return request.isFirstmate ? firstmateMove(request) : crewmateMove(request);
};

/** The first mate starts the review a report wake asks for, as the care guide says. */
function firstmateMove({
  body,
  latestUserTail,
  hasToolResults,
}: ScenarioRequest): ScenarioAnswer | undefined {
  if (hasToolResults) return undefined;
  const asked = [...latestUserTail.matchAll(/committed at ([0-9a-f]{7})/g)].some(
    ([, head]) => head !== undefined && latestUserTail.includes(carefulUnreviewedText({ head })),
  );
  if (!asked) return undefined;
  const taskId = latestUserTail.match(/reported on task ([\w-]+)/)?.[1];
  if (!taskId) return undefined;
  const repo = contextRepos(body).find(([name]) => name !== PERSONAL_WORKSPACE_NAME);
  return {
    calls: [
      {
        name: "spawn_crewmate",
        args: {
          title: "Review the meter fix",
          goal: "The meter fix is reviewed.",
          user_words: "review the meter fix",
          ...(repo ? { repo_id: repo[1] } : {}),
          shape: { review_of: taskId },
        },
      },
    ],
  };
}

function crewmateMove({ body }: ScenarioRequest): ScenarioAnswer | undefined {
  // A brief carries the captain's words, and a reviewer's the builder's too, so the reviewer is read first.
  if (body.includes(REVIEW_BRIEF_OPENING)) return reviewerMove(body);
  return body.includes(REVIEW_ALONG_MARKER) ? builderMove(body) : undefined;
}

/** The reviewer clears the code at the version it is assigned; handed the moved task's report, it reads on. */
function reviewerMove(body: string): ScenarioAnswer {
  const turn = sinceLastUser(body);
  if (turn.results.length || turn.user.includes(MOVED_REPORT)) return { text: REVIEWER_READ };
  const assigned = [...turn.user.matchAll(ASSIGNMENT)].at(-1);
  if (!assigned?.[1] || assigned[2] === undefined) return { text: "" };
  return {
    calls: [
      report("The code is clear.", {
        validation: {
          kind: "review",
          head: assigned[1],
          revision: Number(assigned[2]),
          code: "clear",
          risk: { level: "low", why: "One line of the meter moves." },
          coverage: "complete",
          coverageReason: "The check covers the captain's words.",
          effects: [],
          omitted: [],
          verdict: "inconclusive",
          reason: "Proof runs after the code passes.",
        },
      }),
    ],
  };
}

function builderMove(body: string): ScenarioAnswer {
  const turn = sinceLastUser(body);
  const step = turn.results.length;
  // Moved, it runs its proof there and reports the run, which returns to its review.
  if (turn.user.includes(CONTEXT_CONTINUE_TEXT)) {
    const proof = `${evidenceFolder(body)}/meter.txt`;
    if (step === 0)
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `mkdir -p "$(dirname '${proof}')" && printf 'meter 12:00\\n' > '${proof}' && git rev-parse HEAD`,
            },
          },
        ],
      };
    const head = turn.results[0]?.match(/\b[0-9a-f]{40}\b/)?.[0];
    if (step === 1 && head)
      return { calls: [report(MOVED_REPORT, { validation: proofRun(head, proof) })] };
    return { text: MOVED_REPORT };
  }
  // The proof handoff: it waits for the move, with a check-back, so nothing returns to review.
  if (turn.user.includes(PROOF))
    return step === 0
      ? {
          calls: [
            report(PROOF_WAITS, {
              check_back: {
                minutes: 30,
                waiting_for: "The task's move to the Mac mini",
              },
            }),
          ],
        }
      : { text: PROOF_WAITS };
  // Its brief: plan, commit, then the plain report the app's wake asks a review for.
  if (turn.user.includes(REVIEW_ALONG_MARKER)) {
    if (step === 0)
      return {
        calls: [
          report("Recorded the meter check.", {
            validation: {
              kind: "plan",
              previousRevision: 0,
              reason: "You asked that the meter read on time.",
              scenarios: [CHECK],
            },
          }),
        ],
      };
    if (step === 1)
      return {
        calls: [
          {
            name: "bash",
            args: {
              command:
                'git -c user.name=E2E -c user.email=e2e@localhost commit --allow-empty -q -m "fix: read the meter on time" && git rev-parse HEAD',
            },
          },
        ],
      };
    if (step === 2) return { calls: [report(READY_REPORT)] };
  }
  return { text: READY_REPORT };
}

/** The meter check observed live on the computer the task moved to. */
function proofRun(head: string, proof: string): Record<string, unknown> {
  return {
    kind: "run",
    id: "meter-run",
    head,
    scenarioRevision: 1,
    completion: "complete",
    verdict: "go",
    reason: "The meter check ran on the Mac mini.",
    observations: [
      {
        scenario: CHECK.id,
        result: "pass",
        live: true,
        actual: "The meter read 12:00 on the first paint.",
        evidence: ["meter"],
        standIns: [],
        unproven: [],
        attempted: [],
      },
    ],
    evidence: [{ id: "meter", path: proof, description: "The meter's first value" }],
  };
}

function report(text: string, more: Record<string, unknown> = {}): ScriptedCall {
  return { name: "report", args: { text, ...more } } as ScriptedCall;
}
