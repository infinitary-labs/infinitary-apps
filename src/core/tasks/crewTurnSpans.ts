import { userTextOf } from "@shared/servedFrame";
import type { TaskTimeSpan } from "@shared/taskTime";
import { CLIENT_INTERRUPT_NOTICE, SessionFollower, timeOf } from "../storage/sessionReader";
import type { TaskRecord } from "../storage/taskRecords";
import { crewSessionFiles } from "./crewTranscript";

type JsonRecord = Record<string, unknown>;

/** How many session files the reader follows at once, the least recently read let go first. */
const FOLLOWED_MAX = 64;

/**
 * A crewmate's turns, read from the sessions the app keeps for its task
 * (docs/task-record.md, "Where a task's time went"): each runs from a
 * message the crewmate was sent to the last line of the conversation before
 * the next one. The client's interrupt notice is nobody's message, so it
 * starts no turn. A line with no time of its own takes the newest time read
 * before it. Nothing is written; a session is followed as it grows.
 */
export function turnSpansOf(entries: readonly JsonRecord[]): TaskTimeSpan[] {
  const spans: TaskTimeSpan[] = [];
  let open: TaskTimeSpan | null = null;
  let clock = 0;
  for (const entry of entries) {
    const at = timeOf(entry) ?? clock;
    clock = Math.max(clock, at);
    if (entry.type === "compaction") {
      if (open) open.to = Math.max(open.to, at);
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message as JsonRecord | undefined;
    if (!message) continue;
    if (message.role === "user") {
      const text = userTextOf(message.content).trim();
      if (CLIENT_INTERRUPT_NOTICE.test(text)) {
        if (open) open.to = Math.max(open.to, at);
        continue;
      }
      if (open) spans.push(open);
      open = { from: at, to: at };
      continue;
    }
    if (open) open.to = Math.max(open.to, at);
  }
  if (open) spans.push(open);
  return spans.filter((span) => span.from > 0);
}

export type CrewTurnSpansOptions = {
  /** Where the app keeps a task's sessions (`crewmates/<task>/sessions/`). */
  recordDirOf: (taskId: string) => string;
  /** The file holding the session the crewmate runs now, when it is not the copy in its record dir. */
  currentSession?: (task: TaskRecord) => string | null;
};

/** Every turn a task's crewmate took, across its kept sessions, oldest first. */
export class CrewTurnSpans {
  private readonly followed = new Map<
    string,
    { follower: SessionFollower; generation: number; spans: TaskTimeSpan[] }
  >();

  constructor(private readonly options: CrewTurnSpansOptions) {}

  of(task: TaskRecord): TaskTimeSpan[] {
    const files = crewSessionFiles(
      this.options.recordDirOf(task.id),
      this.options.currentSession?.(task) ?? null,
    );
    return files.flatMap((path) => this.read(path)).sort((a, b) => a.from - b.from);
  }

  private read(path: string): TaskTimeSpan[] {
    let kept = this.followed.get(path);
    if (kept) this.followed.delete(path);
    else kept = { follower: new SessionFollower(path), generation: -1, spans: [] };
    this.followed.set(path, kept);
    if (this.followed.size > FOLLOWED_MAX) {
      const oldest = this.followed.keys().next().value;
      if (oldest !== undefined) this.followed.delete(oldest);
    }
    const { entries, generation } = kept.follower.read();
    if (generation !== kept.generation) {
      kept.generation = generation;
      kept.spans = turnSpansOf(entries);
    }
    return kept.spans;
  }
}
