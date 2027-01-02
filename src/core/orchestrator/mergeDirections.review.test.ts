import { expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import { DecisionStore } from "../storage/decisionStore";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";

/**
 * Intent: INF-20940 - the facts given to the author say in plain words
 * whether an independent review passed for the version offered, so a direction
 * that requires one can be judged on it.
 */

const HEAD = "5d41402abc4b2a76b9719d911017c592ae0b7d21";
const EARLIER = "7d793037a0760186574b0282f2f435e7a1b2c3d4";

/** What the author was told about the review of a finished task's change at HEAD. */
async function toldWith(review: Partial<TaskDelivery>): Promise<string> {
  const h = setup(fakeCrewmate());
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "direct-pr",
  });
  const merge = new MergeDirections(
    {
      ...h,
      copiesOf: () =>
        ({
          fileStats: async () => [
            { path: "src/export/format.ts", status: "M", added: 4, deleted: 1 },
          ],
        }) as unknown as ComputerCopiesSide,
    },
    {
      ledger: new DecisionStore(h.db),
      words: () => "Fix the meter export's date format.",
      directions: () => [
        {
          id: "d-reviewed",
          text: "Merge my changes once an independent review of them has passed.",
          revision: 1,
          origin: "captain-turn",
          heard: { from: "turn" },
          scope: "meter",
        },
      ],
      models: {
        allowsUse: () => true,
        switchMark: () => 0,
        decide: async () => {
          throw new Error("No decision model at an offer");
        },
      },
    },
  );
  const task = seedTask(h.tasks, {
    id: "export-format",
    title: "Fix the meter export's date format",
    status: "running",
    repoId: project.id,
    branch: "inf/export-format",
  });
  seedDelivery(h.tasks, task.id, { headSha: HEAD, ...review });
  const record = h.tasks.get(task.id);
  if (!record) throw new Error("No task export-format");
  const { facts } = await forAuthor(merge, record, {
    title: "The meter export writes dates as the utility reads them",
    body: "<p>The export's dates now follow the utility's format.</p>",
  });
  return String(facts.review_at_offered_version);
}

const NOT_PASSED = "No independent review has passed for this version";

it.each<[string, Partial<TaskDelivery>, string]>([
  ["none ran", {}, NOT_PASSED],
  ["one passed an earlier version only", { reviewVerdict: "pass", reviewSha: EARLIER }, NOT_PASSED],
  ["it had findings", { reviewVerdict: "findings", reviewSha: HEAD }, "had findings"],
  ["it was blocked", { reviewVerdict: "blocked", reviewSha: HEAD }, "was blocked"],
])("tells the author no review passed when %s", async (_case, review, reason) => {
  const told = await toldWith(review);
  expect(told).toContain(NOT_PASSED);
  expect(told).toContain(reason);
});

it.each<[string, Partial<TaskDelivery>]>([
  ["read this version", { reviewVerdict: "pass", reviewSha: HEAD }],
  [
    // docs/delivery-rigor.md: a passed review carries to a rebuilt version whose change is the same.
    "read an earlier version holding the same change",
    {
      reviewVerdict: "pass",
      reviewSha: EARLIER,
      reviewChange: "the-export-change",
      versionReadings: { [HEAD]: "the-export-change" },
    },
  ],
])("tells the author a review passed when it %s", async (_case, review) => {
  expect(await toldWith(review)).toBe("An independent review passed for this version.");
});
