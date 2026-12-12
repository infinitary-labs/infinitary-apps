import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { prose } from "../captainSizedRecord";
import type { Scenario, ScenarioAnswer, ScenarioRequest } from "../mockProvider";

/**
 * A long task's crewmate and the tasks beside it (the latency check's long
 * record test, tests/e2e/latency.check.spec.ts). The sizes and paces are a
 * field reading of the longest record on one computer: about 3,000 actions
 * in its crewmate's kept sessions and about 470 task events, 42 of them
 * steers that carried 0.72 MB, a 4.7 MB task detail answer, while its
 * crewmate called about 4 tools a minute and the other tasks changed the
 * board about twice a minute.
 *
 * The crewmate the first mate commissions with `LONG_RECORD_MARKER` in its
 * title first writes that history through the app, a batch of calls a
 * request, so the record is what the app itself keeps: `ACTION_ROUNDS`
 * batches of `ACTIONS_PER_ROUND` look-ups, after each a batch of
 * `NOTES_PER_ROUND` progress lines until it has written `NOTE_ROUNDS`. It
 * then calls one tool every `LONG_RECORD_CALL_MS` for as long as the app
 * runs, and never reports; the journey's steers join the record then.
 * Each crewmate commissioned with `BOARD_CREW_MARKER` notes its progress once
 * every `BOARD_CREW_PERIOD_MS`, a change of the board each time.
 */
export const LONG_RECORD_MARKER = "keep a long record";
export const ACTION_ROUNDS = 20;
export const ACTIONS_PER_ROUND = 150;
export const NOTE_ROUNDS = 18;
export const NOTES_PER_ROUND = 24;
/** The longest progress line the app keeps. */
const NOTE_CHARS = 500;
export const LONG_RECORD_CALL_MS = 15_000;

export const BOARD_CREW_MARKER = "change the board now and then";
/** Two crewmates, each once a minute: the board changes about twice a minute. */
export const BOARD_CREW_SIZE = 2;
export const BOARD_CREW_PERIOD_MS = 60_000;

/**
 * The rounds a transcript already holds, by the round numbers its calls
 * name: a number that reappears, in a call's answer or a retried request,
 * counts once.
 */
function rounds(body: string, label: string): number {
  return new Set([...body.matchAll(new RegExp(`${label}-(\\d+)\\b`, "g"))].map((m) => m[1])).size;
}

/** A look-up whose action line, the file it reads, is about as long as a described call's. */
const look = (round: number, n: number): ScriptedCall => ({
  name: "read",
  args: {
    path: `notes/action-round-${round}/${prose(100, round * ACTIONS_PER_ROUND + n).replaceAll(" ", "-")}-${n}.md`,
  },
});

const note = (round: number, n: number): ScriptedCall => ({
  name: "note_progress",
  args: {
    text: `${n === 0 ? `note-round-${round} ` : ""}${prose(NOTE_CHARS, round * NOTES_PER_ROUND + n)}`,
  },
});

/**
 * The paced look-ups the stand-in has answered: the first comes only once the
 * whole history is written. Counted here, since the record the window reads
 * may carry less of the history than the app keeps.
 */
let pacedLooks = 0;
export const pacedLooksAnswered = () => pacedLooks;

export const longRecordCrew: Scenario = () => {
  pacedLooks = 0;
  return answer;
};

const answer = (request: ScenarioRequest): ScenarioAnswer | undefined => {
  const { body, isFirstmate, wantsStream } = request;
  if (isFirstmate || !wantsStream) return undefined;
  if (body.includes(BOARD_CREW_MARKER)) {
    const part = body.split("Board change ").length;
    return {
      afterMs: BOARD_CREW_PERIOD_MS,
      calls: [{ name: "note_progress", args: { text: `Board change ${part} of the work.` } }],
    };
  }
  if (!body.includes(LONG_RECORD_MARKER)) return undefined;
  const actionRounds = rounds(body, "action-round");
  const noteRounds = rounds(body, "note-round");
  if (actionRounds < ACTION_ROUNDS && (actionRounds <= noteRounds || noteRounds >= NOTE_ROUNDS))
    return {
      calls: Array.from({ length: ACTIONS_PER_ROUND }, (_, n) => look(actionRounds, n)),
    };
  if (noteRounds < NOTE_ROUNDS)
    return { calls: Array.from({ length: NOTES_PER_ROUND }, (_, n) => note(noteRounds, n)) };
  const paced = body.split("notes/paced-look-").length;
  pacedLooks += 1;
  return {
    afterMs: LONG_RECORD_CALL_MS,
    calls: [{ name: "read", args: { path: `notes/paced-look-${paced}.md` } }],
  };
};
