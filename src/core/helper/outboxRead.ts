import { closeSync, openSync, readSync } from "node:fs";
import { type PlacedEventRecord, placedEventRecordSchema } from "@shared/work";

/** How much of the file is read at a time; only one line beyond it is ever held. */
const PIECE_BYTES = 64 * 1024;
/** The start of a line that names its record: `{"seq":N,"at":T,` fits well within it. */
const HEAD_BYTES = 64;
const NEWLINE = 0x0a;

/** Where one record's line lies in the outbox, to read on from just after it. */
export type OutboxPlace = {
  readonly seq: number;
  /** The line's first byte. */
  readonly start: number;
  /** Just past its newline, or the file's end when it has none yet. */
  readonly end: number;
  /** The line's first bytes, which name the record by its number and time. */
  readonly head: Buffer;
};

/** Sees one record and where its line lies; false stops the reading. */
export type OutboxVisit = (record: PlacedEventRecord, place: OutboxPlace) => boolean;

/**
 * Visits each whole record of a task's outbox, oldest first and each once,
 * holding one line at a time: a line that does not parse is one a stop cut
 * short, and a line a failed write left twice is read once
 * (`PlacedTasks.outbox`). `visit` returns false to stop.
 *
 * Read on from `after` when the line it names is still there, at its own
 * place: a trim rewrites the file and moves every line it keeps, and only the
 * same record at the same offset has the same records after it. Anywhere
 * else, the file is read from its start.
 */
export function readOutbox(file: string, visit: OutboxVisit, after?: OutboxPlace): void {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    // Only a missing file holds no lines: read as empty, an unreadable one
    // would answer as if nothing were kept.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    const resume = after && stillAt(fd, after) ? after : undefined;
    let position = resume?.end ?? 0;
    let newest = resume?.seq ?? 0;
    let lineStart = position;
    let fragments: Buffer[] = [];
    let size = 0;
    const line = (end: number): boolean => {
      const start = lineStart;
      lineStart = end;
      if (!size) return true;
      const bytes = Buffer.concat(fragments, size);
      fragments = [];
      size = 0;
      let value: unknown;
      try {
        value = JSON.parse(bytes.toString("utf8"));
      } catch {
        return true;
      }
      const parsed = placedEventRecordSchema.safeParse(value);
      if (!parsed.success || parsed.data.seq <= newest) return true;
      newest = parsed.data.seq;
      const head = Buffer.from(bytes.subarray(0, HEAD_BYTES));
      // The record as it was written, which the schema accepts, and not the
      // schema's copy, which orders its keys anew.
      return visit(value as PlacedEventRecord, { seq: newest, start, end, head });
    };
    const piece = Buffer.allocUnsafe(PIECE_BYTES);
    for (;;) {
      const length = readSync(fd, piece, 0, piece.length, position);
      if (length === 0) break;
      let from = 0;
      for (let i = 0; i < length; i++) {
        if (piece[i] !== NEWLINE) continue;
        if (i > from) {
          fragments.push(Buffer.from(piece.subarray(from, i)));
          size += i - from;
        }
        if (!line(position + i + 1)) return;
        from = i + 1;
      }
      if (from < length) {
        fragments.push(Buffer.from(piece.subarray(from, length)));
        size += length - from;
      }
      position += length;
    }
    line(position);
  } finally {
    closeSync(fd);
  }
}

/** The records after `kept`, oldest first, as `readOutbox` visits them. */
export function outboxRecords(file: string, kept: number): PlacedEventRecord[] {
  const records: PlacedEventRecord[] = [];
  readOutbox(file, (record) => {
    if (record.seq > kept) records.push(record);
    return true;
  });
  return records;
}

/** The line `place` names begins a line at its own offset, with the same first bytes. */
function stillAt(fd: number, place: OutboxPlace): boolean {
  if (place.start > 0) {
    const before = Buffer.alloc(1);
    if (readSync(fd, before, 0, 1, place.start - 1) !== 1 || before[0] !== NEWLINE) return false;
  }
  const head = Buffer.alloc(place.head.length);
  return readSync(fd, head, 0, head.length, place.start) === head.length && head.equals(place.head);
}
