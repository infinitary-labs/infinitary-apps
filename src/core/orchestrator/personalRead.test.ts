import { PERSONAL_READ_FIELD } from "@shared/personalSet";
import { expect, it } from "vitest";
import type { CrewCore } from "./crewCore";
import { notePersonalRead } from "./personalRead";

const VERSION = `${"c0ffee".repeat(10)}abcd`;

/** A task's timeline as the history keeps it: each note with its data. */
function world() {
  const timeline: { text: unknown; data?: Record<string, unknown> }[] = [];
  const core = {
    options: {
      personalVersion: async () => ({ version: VERSION, since: 5, files: 3 }),
      tasks: {
        timeline: () => timeline,
        note: (_id: string, text: unknown, options: { data?: Record<string, unknown> }) =>
          timeline.push({ text, data: options.data }),
      },
    },
  } as unknown as Pick<CrewCore, "options">;
  return { core, timeline };
}

it("names the folder and the version in the history, and again when only the folder changes", async () => {
  const { core, timeline } = world();
  await notePersonalRead(core, "task-1", "local", true, "/accounts/.claude-work");
  expect(timeline).toHaveLength(1);
  expect(timeline[0]?.text).toMatchObject({
    m: "recordNoteCrewPersonalReadFolder",
    a: { version: VERSION.slice(0, 12), source: ".claude-work" },
  });
  expect(timeline[0]?.data?.[PERSONAL_READ_FIELD]).toMatchObject({
    version: VERSION,
    home: true,
    source: ".claude-work",
  });
  await notePersonalRead(core, "task-1", "local", true, "/accounts/.claude-work");
  expect(timeline).toHaveLength(1);
  await notePersonalRead(core, "task-1", "local", true, "/other/.claude-ops-two");
  expect(timeline).toHaveLength(2);
  await notePersonalRead(core, "task-1", "local", true);
  expect(timeline).toHaveLength(3);
  expect(timeline[2]?.text).toMatchObject({ m: "recordNoteCrewPersonalRead" });
});
