import { computerLoadReadingSchema, type PrivacyWait } from "@shared/load";
import type { ComputerResourcesView, ResourceObservation } from "@shared/resources";
import { afterEach, beforeEach, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { InboxStore } from "../storage/inboxStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { attachComputerNotices } from "./computerNotices";

// #922, by INF-18541's approved plan: a question macOS asks on any Mac shows on
// its task, and a restart of the home neither repeats a line nor leaves one open.
const observation: Extract<ResourceObservation, { status: "sampled" }> = {
  epoch: "5e2d7a90-31c4-4b8f-a6e2-0c9d8b7f1a34",
  sequence: 1,
  status: "sampled",
  sampleMs: 2000,
  cpu: { logicalCpus: 10, idleFraction: 0.62 },
  memory: {
    totalBytes: 17_179_869_184,
    freeBytes: 1_288_490_188,
    availableBytes: 6_442_450_944,
    memoryPressure: "normal",
  },
};
const wait: PrivacyWait = {
  id: "3f0b7c52-8a14-4a0e-9d1b-6f2c9e5d7a18",
  taskId: "795ec4ec",
  question: "documents",
  program: "ls",
  state: "waiting",
  standing: true,
  agoMs: 1_200,
};

let db: ReturnType<typeof freshDatabase>;
let tasks: TaskService;
beforeEach(() => {
  db = freshDatabase();
  tasks = new TaskService({ db, strict: true });
  seedTask(tasks, { id: "795ec4ec", title: "Tidy the notes", status: "running" });
});
afterEach(() => {
  db.close();
});

function home() {
  const general: string[] = [];
  let hear!: (view: ComputerResourcesView) => void;
  attachComputerNotices(
    {
      computerResources: { acknowledgeDisk: () => {} },
      computerResourceFeed: { snapshot: () => ({ computers: [] }) },
      attachPressure: (full) => {
        hear = full;
      },
    },
    {
      tasks,
      inbox: new InboxStore(db),
      here: { list: async () => ({ stops: [], programs: [], runs: [], kept: [] }) },
      moves: {
        readMoveOptions: async () => ({ ok: false as const, text: "" }),
        eligibility: { moveWouldWaitFor: () => [] },
      },
      work: { ask: async () => undefined, inReach: () => false, takesCurrentWork: () => false },
      notify: () => null,
      steer: () => undefined,
      steerOverAsk: () => undefined,
      steerProgram: () => undefined,
      broadcast: (event) => {
        if (event.type === "firstmate_note") general.push(event.text);
      },
    },
  );
  return {
    general,
    observe: (privacyWaits: PrivacyWait[], status: "fresh" | "unknown" = "fresh") =>
      hear({
        computers: [
          {
            computerId: "studio-mac",
            label: "Studio Mac",
            reading: { status: "fresh", observation, ageMs: 0 },
            load: computerLoadReadingSchema.parse({ status, runs: [], privacyWaits }),
          },
        ],
      }),
  };
}
const written = () =>
  tasks
    .timeline("795ec4ec")
    .map((entry) => entry.text)
    .filter((text) => text.includes("macOS"));

const ASKS = "Waiting on macOS on Studio Mac: may Infinitary read Documents, for ls?";

it("shows a waiting question as the task's Now, once, and one closing line after a restart", () => {
  const first = home();
  first.observe([wait]);
  first.observe([wait]);
  expect(written()).toEqual([ASKS]);
  const second = home();
  second.observe([wait]);
  // A lost connection says nothing about the question.
  second.observe([wait], "unknown");
  expect(written()).toEqual([ASKS]);
  second.observe([{ ...wait, state: "refused" }]);
  home().observe([{ ...wait, state: "refused" }]);
  expect(written()).toHaveLength(2);
  expect(written().find((text) => text !== ASKS)).toContain("Studio Mac");
  expect(second.general).toEqual([]);
});

it("says in the general Activity what no open task owns, once", () => {
  const { taskId: _none, ...unowned } = wait;
  const { observe, general } = home();
  observe([unowned]);
  observe([unowned]);
  expect(general).toEqual([ASKS]);
  expect(written()).toEqual([]);
});

it("names no permission for a question this build does not know", () => {
  home().observe([{ ...wait, question: "a-later-question", program: "" }]);
  const [line] = written();
  expect(line).toContain("Studio Mac");
  expect(line).not.toContain("a-later-question");
});

it("closes the line of a wait that ended in a way this build does not know", () => {
  const { observe } = home();
  observe([wait]);
  observe([{ ...wait, state: "a-later-end" }]);
  observe([{ ...wait, state: "a-later-end" }]);
  expect(written()).toHaveLength(2);
  expect(written().join()).not.toContain("a-later-end");
});

it("gives a task's next question its own pair of lines", () => {
  const { observe } = home();
  const next = { ...wait, id: "b1c7a0de-95f2-4c36-8f3b-2a7d90e41c55" };
  observe([wait]);
  observe([next, { ...wait, state: "allowed" }]);
  observe([
    { ...next, state: "refused" },
    { ...wait, state: "allowed" },
  ]);
  expect(written().filter((text) => text === ASKS)).toHaveLength(2);
  expect(written()).toHaveLength(4);
});
