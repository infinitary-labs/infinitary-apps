import type { RiskDeclaration } from "@shared/cards";
import { expect, it } from "vitest";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections } from "./mergeDirections";

const HEAD = "5d41402abc4b2a76b9719d911017c592ae0b7d21";

/** A reading as a crewmate declares it on a merge card, high on Undo alone. */
const READING: RiskDeclaration = {
  blast: { level: "low", why: "Only the meter's export path changes" },
  behavior: { level: "medium", why: "Adds an export a person opts into" },
  undo: { level: "high", why: "The export sends readings to the utility" },
  evidence: { level: "low", why: "Shown exporting end to end against a local server" },
  sensitivity: { level: "medium", why: "Reads the saved meter settings" },
  novelty: { level: "low", why: "Edits the existing export code" },
  deps: { level: "low", why: "No package added" },
};

const ALL_LOW: RiskDeclaration = Object.fromEntries(
  Object.entries(READING).map(([dimension, rating]) => [dimension, { ...rating, level: "low" }]),
) as RiskDeclaration;

it("gives the author the declared risk and rejects high or missing ratings", async () => {
  const h = setup(fakeCrewmate());
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  });
  const undo: MergeDirection = {
    id: "d-meter-undo",
    text: "In meter, a change rated high on Undo asks me before it merges.",
    revision: 1,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  const low: MergeDirection = {
    id: "d-meter-low",
    text: "In meter, a change rated low on every risk dimension merges on its own once all checks pass.",
    revision: 1,
    origin: "captain-turn",
    heard: { from: "turn" },
    scope: project.id,
  };
  let directions: MergeDirection[] = [undo];
  const owner = new MergeDirections(
    {
      ...h,
      copiesOf: () =>
        ({
          fileStats: async () => [
            { path: "src/export/utility.ts", status: "M", added: 64, deleted: 3 },
          ],
        }) as unknown as ComputerCopiesSide,
    },
    {
      ledger: new DecisionStore(h.db),
      words: () => "Send the meter's readings to the utility each night.",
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
    title: "The meter sends its readings to the utility each night",
    body: "<p>A nightly export of the meter's readings to the utility.</p>",
  };
  const offerOn = (id: string) => {
    const task = seedTask(h.tasks, {
      id,
      title: "Send the meter's readings to the utility",
      status: "running",
      repoId: project.id,
      branch: `inf/${id}`,
    });
    h.tasks.delivery.recordChangeEvidence(task.id, { headSha: HEAD });
    const record = h.tasks.get(task.id);
    if (!record) throw new Error(`No task ${id}`);
    return record;
  };

  const declared = offerOn("export-declared");
  const author = await forAuthor(owner, declared, card, READING);
  expect(author.facts.risk).toEqual(READING);
  const answer = author.yes(`d:${undo.id}`);
  expect(await owner.offer(declared, undefined, card, READING, answer)).toMatchObject({
    choice: "ask:author",
    card: { risk: READING },
  });
  expect(await owner.offer(declared, undefined, card, undefined, answer)).toMatchObject({
    choice: "ask:author",
  });
  directions = [low];
  const fresh = await forAuthor(owner, declared, card, ALL_LOW);
  expect(
    await owner.offer(declared, undefined, card, ALL_LOW, fresh.yes(`d:${low.id}`)),
  ).toMatchObject({ choice: `merge:d:${low.id}` });
});
