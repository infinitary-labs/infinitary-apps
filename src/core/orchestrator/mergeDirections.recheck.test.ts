import { expect, it } from "vitest";
import { fakeCrewmate, METER_RISK, setup } from "../../../tests/helpers/crewHarness";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";

const HEAD = "3379ba48f52c7bb148dec39110463c4d0b280d09";

it("stops the old recommendation and names every change across all nonempty combinations of four fact changes", async () => {
  const h = setup(fakeCrewmate());
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  });
  const tests: MergeDirection = {
    id: "d-meter-tests",
    text: "In meter, a pull request that changes only tests (adds or repairs tests, never weakening, skipping or deleting one) merges on its own once all checks pass.",
    revision: 5,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  const sweep: MergeDirection = {
    id: "d-meter-sweep",
    text: 'In meter, a fix started by the daily 2 AM backlog fix sweep merges on its own once all checks pass, "unless any risk assessment dimension is high".',
    revision: 1,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  // Recorded from the captain's turn, but its current revision was never heard from them.
  const docs: MergeDirection = {
    id: "d-meter-docs",
    text: "In meter, a change to the docs alone merges on its own once all checks pass.",
    revision: 2,
    origin: "captain-turn",
    scope: project.id,
  };
  let directions: MergeDirection[] = [];
  let words = "";
  const owner = new MergeDirections(
    {
      ...h,
      copiesOf: () =>
        ({
          fileStats: async () => [
            {
              path: "android/app/src/test/ShortcutsJourney.kt",
              status: "M",
              added: 41,
              deleted: 6,
            },
          ],
        }) as unknown as ComputerCopiesSide,
    },
    {
      ledger: new DecisionStore(h.db),
      words: () => words,
      directions: () => directions,
      models: {
        allowsUse: () => true,
        switchMark: () => 0,
        decide: async () => {
          throw new Error("No decision model at an offer");
        },
      },
    },
  );
  const card = {
    title: "ShortcutsJourney taps Send once its panel rests",
    body: "<p>Only the Android journey's test code changes.</p>",
  };
  const changes = ["added", "revised", "retired", "words"] as const;
  let cases = 0;
  for (let set = 1; set < 1 << changes.length; set++) {
    const made = new Set(changes.filter((_, at) => set & (1 << at)));
    const label = JSON.stringify({ made: [...made] });
    directions = [tests, docs];
    words = "Make the shortcuts journey's Send tap wait for the keyboard.";
    const task = seedTask(h.tasks, {
      id: `shortcuts-${cases++}`,
      title: "ShortcutsJourney's Send tap misses as the keyboard rises",
      status: "running",
      repoId: project.id,
      branch: `inf/shortcuts-send-${cases}`,
    });
    h.tasks.delivery.recordChangeEvidence(task.id, { headSha: HEAD });
    const record = () => {
      const read = h.tasks.get(task.id);
      if (!read) throw new Error(`No task: ${label}`);
      return read;
    };
    const offered = await forAuthor(owner, record(), card);
    const first = await owner.offer(
      record(),
      undefined,
      card,
      METER_RISK,
      offered.yes("d:d-meter-tests"),
    );
    if (first?.choice !== "merge:d:d-meter-tests") throw new Error(`No first approval: ${label}`);
    const approval = {
      cardId: "card-shortcuts",
      id: "d-meter-tests",
      revision: 5,
      words: tests.text,
      head: HEAD,
      row: first.row,
    };

    if (made.has("added")) directions = [...directions, sweep];
    if (made.has("retired")) directions = directions.filter((d) => d.id !== tests.id);
    else if (made.has("revised"))
      directions = directions.map((d) =>
        d.id === tests.id
          ? { ...d, revision: 6, text: `${d.text} Product changes stay ask-first.` }
          : d,
      );
    if (made.has("words")) words = `${words} Keep the old tap's test too.`;
    expect(owner.current(record(), undefined, HEAD), label).toMatchObject({ choice: "ask:author" });
    const result = await owner.recheck(record(), undefined, approval);
    const named = {
      added: "direction d:d-meter-sweep was added",
      revised: "direction d:d-meter-tests changed",
      retired: "direction d:d-meter-tests no longer applies",
      words: "your words on the task changed",
    };
    for (const change of changes)
      if (change === "revised" && made.has("retired"))
        expect(result.ends, label).not.toContain(named.revised);
      else if (made.has(change)) expect(result.ends, label).toContain(named[change]);
      else expect(result.ends, label).not.toContain(named[change]);
    const now = owner.current(record(), undefined, HEAD);
    expect(now !== "checking" && now?.row !== approval.row, label).toBe(true);
  }
  expect(cases).toBe(15);
});
