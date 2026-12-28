/**
 * Every session's hook reads its record on one shared thread, and a hook's
 * wait for it ends at its own time: a Claude hook's 2 seconds, or its call's
 * end (docs/hooks.md, "The record"). A long session's record, confirmed
 * whole before a response takes a number, must not hold another session's
 * read until that wait is over, or the other hook goes without its response.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SessionLinesThread } from "./sessionLinesThread";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const line = (entry: object) => `${JSON.stringify(entry)}\n`;

const PROMPT = line({
  type: "user",
  uuid: "u-prompt",
  message: { role: "user", content: "Run the build" },
});

const CALL = line({
  type: "assistant",
  uuid: "u-a1",
  parentUuid: "u-prompt",
  message: {
    id: "msg_01A",
    role: "assistant",
    content: [{ type: "tool_use", id: "toolu_01", name: "Bash", input: { command: "pnpm build" } }],
  },
});

/** A tool's result of `mebibytes` mebibytes or so, as a long build's output is. */
const result = (n: number, mebibytes: number) =>
  line({
    type: "user",
    uuid: `u-r${n}`,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: `toolu_${n}`,
          content: "compiled module\n".repeat(65_536 * mebibytes),
        },
      ],
    },
  });

// Each over three of the thread's 8 MiB slices.
const LONG_RECORD = PROMPT + Array.from({ length: 26 }, (_, n) => result(n, 1)).join("");
const LONG_LINE = result(0, 26);

describe("records read on the session lines thread", () => {
  it.each([
    {
      ask: "confirms a long record",
      long: LONG_RECORD,
      asked: (thread: SessionLinesThread, path: string): Promise<unknown> =>
        thread.same(path, [{ to: Buffer.byteLength(LONG_RECORD), digest: sha256(LONG_RECORD) }]),
      answer: sha256(LONG_RECORD),
    },
    {
      ask: "reads a line longer than a step",
      long: LONG_LINE,
      asked: (thread: SessionLinesThread, path: string): Promise<unknown> =>
        thread.lines(path, 0, 512 * 1024),
      answer: expect.objectContaining({
        through: Buffer.byteLength(LONG_LINE),
        digest: sha256(LONG_LINE),
      }),
    },
  ])(
    "answers another session's read and confirm while it $ask",
    async ({ long, asked, answer }) => {
      const dir = scratchDir("infinitary-session-lines-");
      const short = PROMPT + CALL;
      const longPath = join(dir, "long.jsonl");
      const shortPath = join(dir, "short.jsonl");
      writeFileSync(longPath, long);
      writeFileSync(shortPath, short);
      const thread = new SessionLinesThread();
      const order: string[] = [];
      const settles = <T>(name: string, ask: Promise<T>) =>
        ask.then((value) => {
          order.push(name);
          return value;
        });

      const longAsk = settles("long", asked(thread, longPath));
      const shortRead = settles("short read", thread.lines(shortPath, 0, 512 * 1024));
      const shortConfirm = settles(
        "short confirm",
        thread.same(shortPath, [{ to: Buffer.byteLength(short), digest: sha256(short) }]),
      );

      expect(await shortRead).toMatchObject({
        through: Buffer.byteLength(short),
        digest: sha256(short),
      });
      expect(await shortConfirm).toBe(sha256(short));
      expect(await longAsk).toEqual(answer);
      expect(order).toEqual(["short read", "short confirm", "long"]);
    },
  );
});
