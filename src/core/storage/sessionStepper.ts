import { bytesBetween } from "./savedPictures";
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

/**
 * How many bytes before where reading stopped a step compares with what it
 * read there: a session written again in place, even at its old size, no
 * longer holds them, while one that only grew still does. A rewrite that
 * keeps these bytes as they were goes unseen.
 */
const READ_END_BYTES = 256;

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
  /** The bytes just before the tail's offset, as the last step read them. */
  private readEnd = Buffer.alloc(0);

  constructor(path: string) {
    this.path = path;
    this.tail = new SessionTail(path);
  }

  /**
   * The whole lines in the next `max` bytes. A line longer than that is
   * looked through over several steps that give no entries, so no step reads
   * much more than `max` bytes but for the line it finds the end of.
   */
  next(max: number): SessionStep {
    const look = fileLook(this.path);
    if (!look) return { restarted: false, entries: [], more: false, file: null };
    const restarted = this.tail.follow(look.ino, look.size, this.rewritten());
    if (restarted)
      this.claude = this.tail.dialect === "claude" ? new ClaudeSessionMapper([]) : null;
    if (restarted || look.size < this.looked) this.looked = this.tail.offset;
    if (this.tail.dialect === null)
      return { restarted: true, entries: [], more: false, file: null };
    const lines = this.take(look.size, max);
    const { offset } = this.tail;
    this.readEnd = bytesBetween(this.path, Math.max(0, offset - READ_END_BYTES), offset);
    for (const line of lines ?? []) this.claude?.push(line);
    return {
      restarted,
      entries: this.claude ? this.claude.take() : (lines ?? []),
      more: lines !== null && offset < look.size,
      file: look,
    };
  }

  /** Whether the bytes before the tail's offset are no longer what the last step read there. */
  private rewritten(): boolean {
    const { offset } = this.tail;
    return !bytesBetween(this.path, offset - this.readEnd.length, offset).equals(this.readEnd);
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
