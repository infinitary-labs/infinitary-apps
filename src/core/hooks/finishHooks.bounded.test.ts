import type { GateAction } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import type { KeptValidationInput } from "@shared/liveValidation";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { DeclaredCardInput, ServedToolDelegate } from "../session/tools";
import type { ReportDeclaration } from "../tasks/taskTurns";
import { checkBeforeFinish } from "./finishHooks";

/**
 * Issue #2112's third ask and its approved plan, "the check before done":
 * "no covered step passes while a turned-on check refuses it", where the
 * covered steps are a finished report, a hand-off to review and an outcome
 * card, and "a blocker report, a question card and a progress note always
 * pass". Every step below meets every way a hook ends, as a person's hook
 * and as an organization's, on every runtime, each hook a real command
 * through the system shell. Whether a step is covered is typed here from
 * the plan's words, never asked of the code.
 */

const work = scratchDir("inf-finish-hooks-");
const shellOnly = process.platform === "win32";

const HANDED_OVER = "the step reached the app";
const REASON = "3 tests fail in cart.test.ts";

type Way = { name: string; refuses: boolean; words?: string; hook: Partial<HookRun> };

const exits = (code: number, words = "") =>
  words ? `cat >/dev/null; echo '${words}' >&2; exit ${code}` : `cat >/dev/null; exit ${code}`;

const WAYS: readonly Way[] = [
  { name: "passes", refuses: false, hook: { parts: [exits(0)] } },
  { name: "prints plain text", refuses: false, hook: { parts: ["cat >/dev/null; echo all good"] } },
  { name: "exits 1", refuses: false, words: REASON, hook: { parts: [exits(1, REASON)] } },
  { name: "exits 2", refuses: true, words: REASON, hook: { parts: [exits(2, REASON)] } },
  {
    name: "answers block",
    refuses: true,
    words: REASON,
    hook: { parts: [`cat >/dev/null; echo '{"decision":"block","reason":"${REASON}"}'`] },
  },
  {
    name: "has no kept copy here",
    refuses: true,
    words: "check.sh",
    hook: {
      parts: [{ file: 0 }],
      files: [{ sha256: "a".repeat(64), name: "check.sh", exec: true }],
    },
  },
  {
    name: "cannot run as written",
    refuses: true,
    words: "not an absolute path",
    hook: { refuse: "its script is not an absolute path" },
  },
  {
    name: "runs past its limit",
    refuses: true,
    words: "time limit",
    hook: { timeout: 1, parts: ["sleep 20"] },
  },
];

const plan = { kind: "plan" } as KeptValidationInput;
const request = { kind: "request" } as KeptValidationInput;
const verdict = { kind: "review" } as KeptValidationInput;
const run = (went: "go" | "inconclusive") =>
  ({ kind: "run", verdict: went }) as unknown as KeptValidationInput;
const wait = { reason: "Pick the plan on my card." };
const checkBack = { minutes: 10, waitingFor: "the build" };
const workWait = { observation: "The registry is down.", cheapestWay: "Wait for it." };

type Step = { name: string; covered: boolean; do: (at: ServedToolDelegate) => unknown };

const report = (name: string, covered: boolean, declared?: ReportDeclaration): Step => ({
  name: `report: ${name}`,
  covered,
  do: (at) => at.onReport?.("The importer is fixed.", undefined, declared),
});
const card = (name: string, covered: boolean, fields: Partial<DeclaredCardInput>): Step => ({
  name: `card: ${name}`,
  covered,
  do: (at) => at.onCard?.({ title: "The importer", body: "<p>Fixed.</p>", actions: [], ...fields }),
});
const answers = [
  { id: "a", label: "Use A" },
  { id: "b", label: "Use B" },
] as DeclaredCardInput["actions"];
const merge = [{ id: "merge", effect: { kind: "merge" } }] as DeclaredCardInput["actions"];
const settle = [
  { id: "drop", label: "Discard", effect: { kind: "settle", mode: "discard" } },
] as DeclaredCardInput["actions"];

const STEPS: readonly Step[] = [
  report("finished", true, { finished: true }),
  report("finished while it waits on the captain", true, { finished: true, wait }),
  report("plain, which hands its version to a review", true),
  report("asks for its review to start", true, { needsFirstmate: "Start the review of 1a2b3c4." }),
  report("a passing live proof", true, { validation: run("go") }),
  report("a passing live proof beside a wait", true, { validation: run("go"), wait }),
  report("an inconclusive live proof", true, { validation: run("inconclusive") }),
  report("a plan record that also asks for its review", true, {
    validation: plan,
    needsFirstmate: "Start the review.",
  }),
  report("waits on the captain", false, { wait }),
  report("waits on a job", false, { checkBack }),
  report("waits on another task", false, { waitsOn: ["t2"] }),
  report("waits on outside work", false, { workWait }),
  report("a stop the project asks for", false, { stop: { why: "Freeze.", until: "Monday." } }),
  report("a blocker the first mate must act on", false, {
    workWait,
    needsFirstmate: "Unblock it.",
  }),
  report("an inconclusive live proof that waits", false, { validation: run("inconclusive"), wait }),
  report("a plan record", false, { validation: plan }),
  report("a request record", false, { validation: request }),
  report("a reviewer's verdict", false, { validation: verdict }),
  card("the outcome, nothing to answer", true, {}),
  card("a merge card", true, { actions: merge }),
  card("a merge card that also asks", true, { actions: merge, asking: true }),
  card("a story note", true, { presentationRevision: 2 }),
  card("the end of the task", true, { actions: settle }),
  card("a question", false, { actions: answers, asking: true }),
  card("a question left undeclared", false, { actions: answers }),
  card("a question with text fields alone", false, { asking: true }),
  card("a progress line", false, { reply: "Halfway there.", interim: true }),
  card("a browser hand-off", false, {
    browserHandoff: { site: "example.com", reason: "Sign in.", after: "I go on." },
  }),
  {
    name: "show_merge_card",
    covered: true,
    do: (at) => at.onShowMergeCard?.({ card: { id: "merge-importer" } }),
  },
  { name: "a progress note", covered: false, do: (at) => at.onProgress?.("Tests next.") },
];

const RUNTIMES = ["claude", "pi", "antigravity"] as const;

function hookOf(way: Way, organization: boolean): HookRun {
  return {
    id: way.name,
    name: `${organization ? "Organization policy" : "Settings"}: ${way.name}`,
    ...(organization ? { organization: true as const } : {}),
    event: "Stop",
    matcher: "",
    timeout: 30,
    parts: [],
    files: [],
    ...way.hook,
  };
}

/** Takes one step past these hooks: whether it left, what the crewmate read, and what the timeline kept. */
async function take(step: Step, hooks: readonly HookRun[], runtime: (typeof RUNTIMES)[number]) {
  let left = 0;
  const kept: GateAction[] = [];
  const sent = async () => {
    left += 1;
    return HANDED_OVER;
  };
  const at = checkBeforeFinish(
    { onReport: sent, onCard: sent, onShowMergeCard: sent, onProgress: sent },
    {
      hooks: { runs: () => hooks, context: { copies: undefined, owner: "t1" } },
      cwd: work,
      backend: runtime,
      ask: async (action) => {
        kept.push(action);
        return { run: false, step: "hook", key: "k" };
      },
    },
  );
  let read: string;
  try {
    read = JSON.stringify(await step.do(at));
  } catch (error) {
    read = (error as Error).message;
  }
  return { left, read, kept };
}

type Case = {
  step: Step;
  ways: readonly { way: Way; organization: boolean }[];
  runtime: (typeof RUNTIMES)[number];
};

/** Every case that broke the rule, in words, a few at a time so no hook's own limit is spent waiting for a processor. */
async function broken(cases: readonly Case[]): Promise<string[]> {
  const wrong: string[] = [];
  const queue = [...cases];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { step, ways, runtime } = next;
      const hooks = ways.map(({ way, organization }) => hookOf(way, organization));
      const { left, read, kept } = await take(step, hooks, runtime);
      const held = step.covered && ways.some(({ way }) => way.refuses);
      const label = `${step.name} / ${ways.map(({ way, organization }) => `${organization ? "organization's" : "person's"} hook ${way.name}`).join(" + ")} / ${runtime}`;
      if (left !== (held ? 0 : 1)) wrong.push(`${label}: left ${left} times`);
      if (kept.length !== (held ? 1 : 0)) wrong.push(`${label}: kept ${kept.length} refusals`);
      if (held && kept[0]?.hook?.answer !== "deny") wrong.push(`${label}: kept no stop`);
      const first = ways.find(({ way }) => way.refuses) ?? ways[0];
      if (step.covered && first?.way.words && !read.includes(first.way.words))
        wrong.push(`${label}: the crewmate read ${read}`);
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  return wrong;
}

describe.skipIf(shellOnly)("a step that finishes work", () => {
  it("never leaves while a Stop hook refuses it, and a blocker, question or progress note always does", async () => {
    const cases = RUNTIMES.flatMap((runtime) =>
      STEPS.flatMap((step) =>
        [false, true].flatMap((organization) =>
          WAYS.map((way): Case => ({ step, ways: [{ way, organization }], runtime })),
        ),
      ),
    );
    expect(cases).toHaveLength(3 * 30 * 2 * 8);
    expect(await broken(cases)).toEqual([]);
  }, 120_000);

  it("is held when either the organization's hook or the person's refuses, whatever the other says", async () => {
    const step = STEPS[0] as Step;
    const cases = WAYS.flatMap((ours) =>
      WAYS.map(
        (theirs): Case => ({
          step,
          ways: [
            { way: theirs, organization: true },
            { way: ours, organization: false },
          ],
          runtime: "pi",
        }),
      ),
    );
    expect(await broken(cases)).toEqual([]);
  }, 60_000);
});
