import * as fs from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { type OutboxPlace, readOutbox } from "./outboxRead";
import { outboxWriterCore } from "./outboxWriter";

// Intent: each request reads the outbox on from the last event it sent
// instead of from the file's start, and never skips an event when a trim
// rewrote the file between two requests.

const line = (seq: number) =>
  `${JSON.stringify({ seq, at: 1_796_000_000_000 + seq, event: { type: "turn_end", taskId: "t" } })}\n`;

/** The numbers read on from `after`. */
function readOn(file: string, after?: OutboxPlace): number[] {
  const seqs: number[] = [];
  readOutbox(
    file,
    (record) => {
      seqs.push(record.seq);
      return true;
    },
    after,
  );
  return seqs;
}

test("reads on from the last event read, and from the start once a trim moved its line", () => {
  const file = join(scratchDir("infinitary-outbox-read-"), "outbox.jsonl");
  const writer = outboxWriterCore(fs, () => {});
  writer.receive({
    kind: "append",
    id: 1,
    file,
    lines: [1, 2, 3, 4, 5].map(line).join(""),
    through: 5,
  });
  writer.next();
  let fifth: OutboxPlace | undefined;
  readOutbox(file, (record, place) => {
    fifth = place;
    return record.seq < 5;
  });
  writer.receive({ kind: "append", id: 2, file, lines: line(6) + line(7), through: 7 });
  writer.next();
  expect(readOn(file, fifth)).toEqual([6, 7]);
  writer.receive({ kind: "trim", id: 3, file, kept: 3, keepNewest: true });
  writer.next();
  expect(readOn(file, fifth)).toEqual([4, 5, 6, 7]);
});
