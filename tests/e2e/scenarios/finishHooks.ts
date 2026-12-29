import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * A Pi crewmate under a person's Stop hook that refuses until a file exists
 * (docs/hooks.md, "Before a crewmate finishes"): it shows its outcome card
 * and reports finished and is refused both, asks a question, notes progress,
 * reports a blocker, makes the file the hook looks for, and shows the outcome
 * card and reports finished.
 */

/** The crewmate's marker, in its task's ask. */
export const FINISH_MARKER = "sound the hull behind the person's Stop hook";
export const OUTCOME_TITLE = "The hull is sounded";
export const QUESTION_TITLE = "Which plank first?";
export const PROGRESS_TEXT = "Tarring the last seam.";
export const BLOCKER_TEXT = "The hull check fails and I cannot fix it alone.";
export const FINISHED_TEXT = "The hull is sounded and sealed.";

/** The marker of the crewmate that finishes through its shell commands, in its task's ask. */
export const SLOW_FINISH_MARKER = "caulk the hull behind the person's slow Stop hook";

/** Every tool result the script read, in order, for the journey to assert on. */
export const finishResults: string[] = [];

/** The crewmate whose ask holds `marker`, taking one step per answer. */
function takes(marker: string, steps: ScriptedCall[]): Scenario {
  // A repeated round runs in the same worker: it must never read the last round's results.
  finishResults.length = 0;
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream || !body.includes(marker)) return undefined;
      const { user, results } = sinceLastUser(body);
      if (!user.includes(marker)) return { text: "" };
      finishResults.splice(0, finishResults.length, ...results);
      const next = steps[results.length];
      return next ? { calls: [next] } : { text: "" };
    };
}

const bash = (command: string): ScriptedCall => ({ name: "bash", args: { command } });

export function finishHooks(sealed: string): Scenario {
  const outcome: ScriptedCall = {
    name: "emit_card",
    args: { id: "hull-outcome", title: OUTCOME_TITLE, body: "<p>Every plank rings true.</p>" },
  };
  const finished: ScriptedCall = { name: "report", args: { text: FINISHED_TEXT } };
  const question = {
    ...{ id: "hull-question", title: QUESTION_TITLE, body: "<p>Port or starboard?</p>" },
    asking: true,
    actions: [
      { id: "port", label: "Port", default: true },
      { id: "starboard", label: "Starboard" },
    ],
  };
  const wait = { observation: "The hull check fails.", cheapestWay: "Seal the hull first." };
  return takes(FINISH_MARKER, [
    outcome,
    finished,
    { name: "emit_card", args: question },
    { name: "note_progress", args: { text: PROGRESS_TEXT } },
    { name: "report", args: { text: BLOCKER_TEXT, work_wait: wait } },
    bash(`touch '${sealed}'`),
    outcome,
    finished,
  ]);
}

/**
 * A Pi crewmate that finishes through its shell commands under a Stop hook
 * slower than its shell's 3-second limit: it reports finished and, while the
 * hook still runs, reports a blocker from the same shell, then makes the
 * file the hook looks for and reports finished again.
 */
export function slowFinishHooks(sealed: string): Scenario {
  const finished = `infinitary-task-axi report --text '${FINISHED_TEXT}'`;
  const blocker = `infinitary-task-axi report --text '${BLOCKER_TEXT}' --check-back-minutes 20 --check-back-waiting-for 'the hull check'`;
  return takes(SLOW_FINISH_MARKER, [
    bash(`${finished} & sleep 1; ${blocker}; echo 'blocker sent'; wait`),
    bash(`touch '${sealed}'; ${finished}`),
  ]);
}
