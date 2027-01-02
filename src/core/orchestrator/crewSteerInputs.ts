import { createHash } from "node:crypto";
import type { SessionEvent } from "../session/session";
import { entryNote, inputNote } from "../tasks/crewTranscript";
import type { CrewCore } from "./crewCore";
import type { HandedInput, TaskRuntime } from "./crewRuntime";
import { markNoticesRead } from "./priorityNotice";

export function handedInput(
  text: string,
  rows: readonly number[],
  turn: number,
  order: string | undefined,
): HandedInput {
  return {
    sha: createHash("sha256").update(text).digest("hex"),
    text,
    rows: [...rows],
    turn,
    ...(order ? { order } : {}),
  };
}

/** What each session was handed and has read, the part of `CrewSteer` that keeps it. */
export class CrewSteerInputs {
  constructor(protected readonly core: CrewCore) {}

  /**
   * A turn's prompt is handed to its session. The inputs of the turn before stay handed, since a
   * session can say it read one after the next turn starts; older ones its session never read
   * are gone. Its brief's receipt keeps where the prompt's context starts
   * (`TaskTurns.notePromptContext`).
   */
  handPrompt(
    task: TaskRuntime,
    rows: readonly number[],
    prompt: string,
    context: number,
    order?: string,
    taken?: () => void,
  ): void {
    const turn = (task.handedTurns ?? 0) + 1;
    task.handedTurns = turn;
    task.handedInputs = [
      ...(task.handedInputs ?? []).filter((given) => given.turn === turn - 1),
      { ...handedInput(prompt, rows, turn, order), ...(taken ? { taken } : {}) },
    ];
    this.core.options.tasks.turns.notePromptContext(task.id, rows, prompt, context);
  }

  /**
   * A prompt an earlier run of this app handed with order `order`, carrying lane rows `rows`, runs
   * there now that this one follows it: its kept guidance is noted delivered once the session's
   * read names that order, as a prompt handed here is (`CrewTurns.runTurn`). Its words are not
   * known here, so the read notes its rows by the saved entry it names (`entryNote`).
   */
  adoptPrompt(task: TaskRuntime, rows: readonly number[], order: string | undefined): void {
    if (!order || rows.length === 0 || task.handedInputs?.some((given) => given.order === order))
      return;
    const input: HandedInput = {
      ...handedInput("", rows, task.handedTurns ?? 0, order),
      adopted: true,
      taken: () => this.core.turns.noteKeptGuidance(task.id, rows),
    };
    task.handedInputs = [...(task.handedInputs ?? []), input];
  }

  /**
   * The session read an input: the one handed with the order its read names, or, from a session
   * that names none, the one input handed with those words; with two such, the read claims
   * neither, since words alone cannot say which send it took. Only then does the record note its rows
   * as carried, by the entry of the session's record that holds it, so an attempt the session
   * refused or left undelivered, or a row still waiting, claims no input. A model request
   * beginning confirms no input: it can start before one is taken, or for one later refused.
   */
  readInput(task: TaskRuntime, event: SessionEvent): void {
    if (event.type !== "input_read") return;
    const candidates = (task.handedInputs ?? []).filter(
      (given) =>
        !given.read &&
        (event.order !== undefined ? given.order === event.order : given.sha === event.textSha256),
    );
    const input = candidates.length === 1 ? candidates[0] : undefined;
    if (!input) return;
    task.turn.noteHeard(input);
    task.heardRows ??= new Map();
    for (const row of input.rows) task.heardRows.set(row, this.core.now());
    markNoticesRead(this.core.options.inbox, input.rows);
    input.taken?.();
    // A prompt an earlier run handed has no words here: its read places it by its entry alone, and
    // one that names none is left unplaced.
    const note = input.adopted
      ? event.entry !== undefined
        ? entryNote(event.entry)
        : undefined
      : inputNote(input.text, event.entry);
    if (note === undefined) {
      task.handedInputs = task.handedInputs?.filter((given) => given !== input);
      return;
    }
    // A steer recorded only once its session took it holds no event yet: noted then (`noteRead`).
    if (this.core.options.tasks.turns.notePromptRows(task.id, input.rows, note) > 0)
      task.handedInputs = task.handedInputs?.filter((given) => given !== input);
    else input.read = note;
  }

  /** The rows `rows` now have their steered events: a read input that carried them is noted. */
  protected noteRead(task: TaskRuntime, rows: readonly number[]): void {
    for (const input of task.handedInputs ?? []) {
      if (!input.read || !input.rows.some((row) => rows.includes(row))) continue;
      this.core.options.tasks.turns.notePromptRows(task.id, input.rows, input.read);
      task.handedInputs = task.handedInputs?.filter((given) => given !== input);
    }
  }
}
