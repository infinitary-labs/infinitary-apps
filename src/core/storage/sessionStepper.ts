import { bytesBetween } from "./savedPictures";
import type { LinesApart } from "./sessionLinesThread";
import {
  ClaudeSessionMapper,
  type FollowerRead,
  fileLook,
  type JsonRecord,
  SessionTail,
} from "./sessionReader";

/** One step of a session read a part at a time (`SessionStepper`). */
export type SessionStep = {
  /** The session reads from its start again, so what earlier steps gave no longer stands. */
  restarted: boolean;
  /** The entries this step gives, in order, each given once but for its `joined` lines (`ClaudeSessionMapper.take`). */
  entries: readonly JsonRecord[];
  /** Whether lines this look found are still to be taken. */
  more: boolean;
  /** The file as this step found it, null when it could not be read. */
  file: FollowerRead["file"];
};

/** The file as a step found it before it took lines (`SessionStepper.look`). */
export type SessionLook = Pick<SessionStep, "restarted" | "file">;

/**
 * A growing session's entries as `SessionFollower` maps them, a bounded
 * step at a time and none of them kept, for a reader that needs only who
 * wrote each and when (`ClaudeSessionMapper.take`). A long session costs
 * the memory of one step, and one that grew costs only its new lines.
 */
export class SessionStepper {
  private readonly tail: SessionTail;
  private claude: ClaudeSessionMapper | null = null;
  private readonly path: string;
  /** The byte up to which no line's end was found past the tail's offset. */
  private looked = 0;

  constructor(path: string) {
    this.path = path;
    this.tail = new SessionTail(path);
  }

  /** The byte just past the last whole line taken, where the next step's lines start. */
  get offset(): number {
    return this.tail.offset;
  }

  /**
   * The whole lines in the next `max` bytes. A line longer than that is
   * looked through over several steps that give no entries, and the step
   * that finds its end reads it whole.
   */
  next(max: number): SessionStep {
    const look = this.look();
    if (!look.file) return { ...look, entries: [], more: false };
    return this.give(look.file, look.restarted, this.take(look.file.size, max));
  }

  /**
   * The file as the next step finds it, followed from its start again when
   * it was written again; its file null when it cannot be read as a
   * session. A reader that reads the lines from `offset` on elsewhere
   * (`SessionLinesThread.lines`) takes them with `join`.
   */
  look(): SessionLook {
    const file = fileLook(this.path);
    if (!file) return { restarted: false, file: null };
    const restarted = this.tail.follow(file.ino, file.size);
    if (restarted)
      this.claude = this.tail.dialect === "claude" ? new ClaudeSessionMapper([]) : null;
    if (restarted || file.size < this.looked) this.looked = this.tail.offset;
    if (this.tail.dialect === null) return { restarted: true, file: null };
    return { restarted, file };
  }

  /** The step that takes the lines `read` from `offset` on after `look`. */
  join(look: SessionLook, read: Pick<LinesApart, "through" | "entries"> | null): SessionStep {
    if (!look.file) return { ...look, entries: [], more: false };
    const lines = read && read.through > this.tail.offset ? read.entries : null;
    if (read && lines) this.tail.offset = read.through;
    return this.give(look.file, look.restarted, lines);
  }

  private give(
    file: NonNullable<SessionLook["file"]>,
    restarted: boolean,
    lines: JsonRecord[] | null,
  ): SessionStep {
    const { offset } = this.tail;
    for (const line of lines ?? []) this.claude?.push(line);
    return {
      restarted,
      entries: this.claude ? this.claude.take() : (lines ?? []),
      more: lines !== null && offset < file.size,
      file,
    };
  }

  /**
   * The entries of the whole lines in the next `max` bytes not looked
   * through, before byte `size`: none while a longer line is still looked
   * through, and null when no whole line is left.
   */
  private take(size: number, max: number): JsonRecord[] | null {
    const from = Math.max(this.tail.offset, this.looked);
    if (size <= from) return null;
    const to = Math.min(size, from + max);
    const bytes = bytesBetween(this.path, from, to);
    const end = bytes.lastIndexOf(0x0a);
    if (end < 0) {
      this.looked = to;
      return to === size ? null : [];
    }
    const { offset } = this.tail;
    return this.tail.takeOf(
      from === offset ? bytes : bytesBetween(this.path, offset, from + end + 1),
    );
  }
}
