import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SessionPlaces } from "./sessionPlaces";

/**
 * A session read a bounded step at a time gives every entry once, in order,
 * a line longer than a step among them, to the readers that step it until
 * it answers no more (`SessionTurnsReader`, `CaptainPrompts`).
 */

const SESSION = "3e2d1c0b-9a8f-4e7d-8c6b-5a4f3e2d1c0b";

function entry(fields: Record<string, unknown>) {
  return `${JSON.stringify({ timestamp: "2026-12-28T06:00:00.000Z", ...fields })}\n`;
}

it("gives a line longer than a step, and the lines after it, to a reader that steps until no more", () => {
  const path = join(scratchDir("infinitary-session-places-"), `${SESSION}.jsonl`);
  writeFileSync(
    path,
    entry({ type: "session", version: 3, id: SESSION, cwd: "/work/project" }) +
      entry({
        type: "message",
        id: "e1",
        parentId: null,
        message: { role: "user", content: "Run the checks.", timestamp: 1_798_437_600_000 },
      }) +
      entry({
        type: "message",
        id: "e2",
        parentId: "e1",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          toolName: "bash",
          content: [{ type: "text", text: "ok\n".repeat(100_000) }],
          isError: false,
          timestamp: 1_798_437_600_000,
        },
      }) +
      entry({
        type: "message",
        id: "e3",
        parentId: "e2",
        message: { role: "user", content: "Thanks.", timestamp: 1_798_437_600_000 },
      }),
  );
  const ids: unknown[] = [];
  const places = new SessionPlaces(
    () => ({
      add: (entries: readonly Record<string, unknown>[]) =>
        ids.push(...entries.map((read) => read.id)),
    }),
    4,
  );

  while (places.step(path, 64 * 1024).more);

  expect(ids).toEqual([SESSION, "e1", "e2", "e3"]);
});
