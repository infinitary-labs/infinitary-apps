import { setCurrentLanguage } from "@shared/i18n/current";
import { afterEach, expect, it, vi } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";

afterEach(() => {
  setCurrentLanguage("en");
  vi.useRealTimers();
});

const HEAD = "5d41402abc4b2a76b9719d911017c592ae0b7d21";

const sweep: MergeDirection = {
  id: "d-meter-sweep",
  text: 'In meter, a fix started by the daily 2 AM backlog fix sweep merges on its own once all checks pass, "unless any risk assessment dimension is high".',
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "meter",
};

function owner(directions: MergeDirection[]) {
  const h = setup(fakeCrewmate());
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  });
  const ledger = new DecisionStore(h.db);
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
      ledger,
      words: () => "Fix the meter export's date format.",
      directions: () => directions,
      rule: (ruleId) =>
        ruleId === "7c1e94ab"
          ? {
              name: "Backlog fix sweep",
              spec: { kind: "daily", hour: 2, minute: 0, timeZone: "America/Los_Angeles" },
            }
          : undefined,
      models: {
        allowsUse: () => true,
        switchMark: () => 0,
        decide: async () => {
          throw new Error("No decision model at an offer");
        },
      },
    },
  );
  return { h, project, merge };
}

// A direction naming an automation, such as the captain's backlog sweep
// direction, is matched by the run's rule name and schedule, served in
// English whatever the app's language, since the run's id alone is random.
it("serves an automation run's rule name and schedule in English to the author", async () => {
  setCurrentLanguage("fr");
  const { h, project, merge } = owner([sweep]);
  const task = seedTask(h.tasks, {
    id: "sweep-fix",
    title: "Fix the meter export's date format",
    status: "running",
    repoId: project.id,
    branch: "inf/sweep-fix",
  });
  h.tasks.capture.saveOrigin(task.id, {
    kind: "automation",
    ruleId: "7c1e94ab",
    name: "Backlog fix sweep",
    run: 12,
  });
  h.tasks.delivery.recordChangeEvidence(task.id, { headSha: HEAD });
  const record = h.tasks.get(task.id);
  if (!record) throw new Error("No task sweep-fix");
  const { facts } = await forAuthor(merge, record, {
    title: "The meter export writes dates as the utility reads them",
    body: "<p>The export's dates now follow the utility's format.</p>",
  });
  expect(facts.automation).toEqual({
    ruleId: "7c1e94ab",
    run: 12,
    name: "Backlog fix sweep",
    schedule: "Every day at 2:00 AM",
  });
});

// INF-15759: a backlog task the 2 AM sweep starts was filed by something
// else, so the author was served no sweep run and the sweep
// direction never applied. The run that started the work is served.
it("serves the run that started a backlog task, not only the one that filed it", async () => {
  const { h, project, merge } = owner([sweep]);
  const reporter = seedTask(h.tasks, {
    id: "export-audit",
    title: "Audit the meter export",
    status: "completed",
    repoId: project.id,
  });
  const task = seedTask(h.tasks, {
    id: "backlog-fix",
    title: "Fix the meter export's date format",
    status: "running",
    repoId: project.id,
    branch: "inf/backlog-fix",
  });
  h.tasks.capture.saveOrigin(task.id, { kind: "report", taskId: reporter.id });
  h.tasks.capture.saveStartedRun(task.id, {
    kind: "automation",
    ruleId: "7c1e94ab",
    name: "Backlog fix sweep",
    run: 31,
  });
  h.tasks.delivery.recordChangeEvidence(task.id, { headSha: HEAD });
  const record = h.tasks.get(task.id);
  if (!record) throw new Error("No task backlog-fix");
  const { facts } = await forAuthor(merge, record, {
    title: "The meter export writes dates as the utility reads them",
    body: "<p>The export's dates now follow the utility's format.</p>",
  });
  expect(facts.automation).toEqual({
    ruleId: "7c1e94ab",
    run: 31,
    name: "Backlog fix sweep",
    schedule: "Every day at 2:00 AM",
  });
});
