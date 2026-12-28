import { bytesBetween } from "./savedPictures";
import {
  ClaudeSessionMapper,
  type FollowerRead,
  fileStamp,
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
 * read there, for a session written again in place at another size: one
 * that only grew still holds them. One written again at the size it had is
 * known by its change time alone, since an append changes its size, unless
 * the file system dates it as it dated the write before; one that grew while
 * keeping these bytes as they were goes unseen.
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
  /** The file's size and change time as the last step looked at it. */
  private seen = { size: -1, mtimeMs: -1 };

  constructor(path: string) {
    this.path = path;
    this.tail = new SessionTail(path);
  }

  /**
   * The whole lines in the next `max` bytes. A line longer than that is
   * looked through over several steps that give no entries, and the step
   * that finds its end reads it whole unless `over` says the reader waits no
   * longer, so no step reads much more than `max` bytes past that answer.
   */
  next(max: number, over: () => boolean = () => false): SessionStep {
    const look = fileStamp(this.path);
    if (!look) return { restarted: false, entries: [], more: false, file: null };
    const restarted = this.tail.follow(look.ino, look.size, this.rewritten(look));
    this.seen = { size: look.size, mtimeMs: look.mtimeMs };
    if (restarted)
      this.claude = this.tail.dialect === "claude" ? new ClaudeSessionMapper([]) : null;
    if (restarted || look.size < this.looked) this.looked = this.tail.offset;
    if (this.tail.dialect === null)
      return { restarted: true, entries: [], more: false, file: null };
    const lines = this.take(look.size, max, over);
    const { offset } = this.tail;
    this.readEnd = bytesBetween(this.path, Math.max(0, offset - READ_END_BYTES), offset);
    for (const line of lines ?? []) this.claude?.push(line);
    return {
      restarted,
      entries: this.claude ? this.claude.take() : (lines ?? []),
      more: lines !== null && offset < look.size,
      file: { ino: look.ino, size: look.size },
    };
  }

  /** Whether the file was written again since the last step, as far as `READ_END_BYTES` tells. */
  private rewritten(look: { size: number; mtimeMs: number }): boolean {
    if (look.size === this.seen.size && look.mtimeMs !== this.seen.mtimeMs) return true;
    const { offset } = this.tail;
    return !bytesBetween(this.path, offset - this.readEnd.length, offset).equals(this.readEnd);
  }

  /**
   * The entries of the whole lines in the next `max` bytes not looked
   * through, before byte `size`: none while a longer line is still looked
   * through or `over` stops it being read whole, and null when no whole line
   * is left.
   */
  private take(size: number, max: number, over: () => boolean): JsonRecord[] | null {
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
    if (from === offset) return this.tail.takeOf(bytes);
    if (over()) {
      this.looked = from + end;
      return [];
    }
    return this.tail.takeOf(bytesBetween(this.path, offset, from + end + 1));
  }
}
