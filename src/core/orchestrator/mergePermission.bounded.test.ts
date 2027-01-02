import { saidPart } from "@shared/i18n/said";
import { expect, it } from "vitest";
import { fakeCrewmate, METER_RISK, setup } from "../../../tests/helpers/crewHarness";
import { forAuthor } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { MergeDirections, mergeAnswerLine } from "./mergeDirections";
import { mergeGate } from "./settleRefusals";

const HEAD = "3379ba48f52c7bb148dec39110463c4d0b280d09";

/** What merges a change here: only a direction, the project's own setting, or one set at the task's start under `d-tests`. */
const SETTINGS = ["asks first", "merges by itself", "set at start"] as const;
type Setting = (typeof SETTINGS)[number];

const TESTS: MergeDirection = {
  id: "d-tests",
  text: "In meter, a pull request that only adds or repairs tests merges on its own once all checks pass.",
  revision: 1,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "meter",
};
function harness(filesAvailable = true) {
  const h = setup(fakeCrewmate());
  const project = (id: string, autonomy: boolean) =>
    seedProject(h.db, {
      id,
      name: id,
      path: scratchDir(`infinitary-${id}-`),
      origin: `https://github.com/octo/${id}.git`,
      delivery: "queue-pr",
      autonomy,
    });
  const asking = project("meter", false);
  const merging = project("meter-nightly", true);
  const at = {
    directions: [] as MergeDirection[],
  };
  const owner = () =>
    new MergeDirections(
      {
        ...h,
        copiesOf: () =>
          ({
            fileStats: async () => {
              if (!filesAvailable) throw new Error("The offered commit is not in this checkout");
              return [{ path: "src/export/format.test.ts", status: "M", added: 18, deleted: 0 }];
            },
          }) as unknown as ComputerCopiesSide,
      },
      {
        ledger: new DecisionStore(h.db),
        words: () => "Cover the meter export's dates.",
        directions: () => at.directions,
        models: {
          allowsUse: () => true,
          switchMark: () => 0,
          decide: async () => {
            throw new Error("Unexpected model call");
          },
        },
      },
    );
  let made = 0;
  const task = (setting: Setting) => {
    const id = `export-dates-${made++}`;
    seedTask(h.tasks, {
      id,
      title: "Cover the meter export's dates",
      status: "running",
      repoId: setting === "merges by itself" ? merging.id : asking.id,
      branch: `inf/${id}`,
    });
    if (setting === "set at start")
      h.tasks.updateFields(
        id,
        {
          policies: {
            autonomy: true,
            autonomyDirection: { id: TESTS.id, revision: TESTS.revision },
          },
        },
        "firstmate",
      );
    h.tasks.delivery.recordChangeEvidence(id, { headSha: HEAD });
    return () => {
      const record = h.tasks.get(id);
      if (!record) throw new Error(`No task ${id}`);
      return record;
    };
  };
  /** Whether the app itself may merge now, on the grant a merge card would record: the answer's direction, else the setting. */
  const merges = (directions: MergeDirections, record: ReturnType<typeof task>): boolean => {
    const now = directions.current(record(), undefined, HEAD);
    const grant =
      now && now !== "checking" && !now.start && now.choice.startsWith("merge:")
        ? now.row
        : undefined;
    const refused = mergeGate(
      {
        tasks: h.tasks,
        repos: h.repos,
        cards: h.supervisor.cards,
        taskDelivery: () => "queue-pr",
        taskAutonomy: () => h.tasks.policiesOf(record())?.autonomy.value ?? false,
        mergeDecision: () => now,
      },
      record(),
      "merge-pr",
      "app",
      undefined,
      { head: HEAD, decision: grant },
    );
    return !refused;
  };
  return { h, at, owner, task, merges };
}

const CARD = {
  title: "Tests cover the meter export's dates",
  body: "<p>New cases for the export's dates.</p>",
};

it("allows a fresh recommendation only under its own authority, and never past an intervening change", async () => {
  const { h, at, owner, task, merges } = harness();
  const directions = owner();
  for (const setting of SETTINGS) {
    const record = task(setting);
    at.directions = [TESTS];
    expect(merges(directions, record)).toBe(false);
    const { yes } = await forAuthor(directions, record(), CARD);
    for (const under of ["d:d-tests", "d:unknown", "project"])
      for (const flag of [false, true, undefined]) {
        const recommendation = { ...yes(under), autoMerge: flag };
        await directions.offer(record(), undefined, CARD, METER_RISK, recommendation);
        const allowed =
          flag === true &&
          (under === "d:d-tests" || (under === "project" && setting === "merges by itself"));
        expect(merges(directions, record), `${setting} ${under} ${flag}`).toBe(allowed);
        for (const text of [
          "Never merge.",
          "Ask before merging.",
          "Only merge into staging.",
          "Never squash.",
          "Don't use a shared account.",
          "Unreadable",
        ]) {
          at.directions = [TESTS, { ...TESTS, id: "hold", text }];
          expect(merges(directions, record)).toBe(false);
          const next = await forAuthor(directions, record(), CARD);
          expect(next.facts.directions.at(-1).text).toEqual(text);
          await directions.offer(record(), undefined, CARD, METER_RISK, recommendation);
          expect(merges(directions, record)).toBe(false);
          await directions.offer(record(), undefined, CARD, METER_RISK, { autoMerge: false });
          expect(merges(directions, record)).toBe(false);
          at.directions = [TESTS];
          await directions.offer(record(), undefined, CARD, METER_RISK, recommendation);
        }
      }
  }
  await h.supervisor.disposeAll();
});

it("leaves a merge to the person when any direction asks, even past a passed Careful review", async () => {
  const { h, at, owner, task, merges } = harness();
  const directions = owner();
  const asking = { ...TESTS, id: "d-careful", text: "Always ask me before merging Careful work." };
  at.directions = [TESTS, asking];
  for (const setting of SETTINGS)
    for (const rigor of ["quick", "standard", "reviewed"] as const)
      for (const [says, holds] of [
        ["no", false],
        ["careful", rigor === "reviewed"],
        ["yes", true],
      ] as const)
        for (const under of ["d:d-tests", "project"]) {
          const record = task(setting);
          h.tasks.updateFields(record().id, { policies: { rigor } }, "firstmate");
          seedDelivery(h.tasks, record().id, {
            headSha: HEAD,
            reviewSha: HEAD,
            reviewVerdict: "pass",
          });
          const { yes } = await forAuthor(directions, record(), CARD);
          const receipt = await directions.offer(
            record(),
            undefined,
            CARD,
            METER_RISK,
            yes(under, { "d:d-careful": says }),
          );
          const name = `${setting} ${rigor} ${under} ${says}`;
          const granted = under === "d:d-tests" || setting === "merges by itself";
          expect(merges(directions, record), name).toBe(granted && !holds);
          if (!receipt) throw new Error(`No answer kept: ${name}`);
          if (holds)
            expect(mergeAnswerLine(receipt), name).toEqual({
              words: saidPart("mergeDirectionAsk", { id: "d:d-careful" }),
              revision: asking.revision,
            });
        }
  await h.supervisor.disposeAll();
});

it("holds a recommendation after a review change, an earlier review or an offer for another head", async () => {
  const { h, at, owner, task, merges } = harness();
  const directions = owner();
  const record = task("merges by itself");
  at.directions = [{ ...TESTS, text: "Allow low, or medium with a Careful pass." }];
  h.tasks.updateFields(record().id, { policies: { rigor: "reviewed" } }, "firstmate");
  for (const verdict of ["pass", "blocked", "findings", undefined] as const)
    for (const exact of [true, false]) {
      seedDelivery(h.tasks, record().id, {
        headSha: HEAD,
        reviewSha: exact ? HEAD : "earlier",
        reviewVerdict: verdict,
      });
      const offered = await forAuthor(directions, record(), CARD);
      const answer = offered.yes(`d:${TESTS.id}`);
      const recommendation = {
        ...answer,
        mergeSource: { ...answer.mergeSource, review: "medium" as const },
      };
      await directions.offer(record(), undefined, CARD, METER_RISK, recommendation);
      expect(merges(directions, record)).toBe(exact && verdict === "pass");
      expect(directions.current(record(), undefined, "different")).toMatchObject({
        choice: "ask:author",
      });
      seedDelivery(h.tasks, record().id, {
        headSha: HEAD,
        reviewSha: HEAD,
        reviewVerdict: "blocked",
      });
      expect(merges(directions, record)).toBe(false);
    }
  await h.supervisor.disposeAll();
});

it("checks the current review before sending, including on either side of a reload", async () => {
  const { h, at, owner, task, merges } = harness();
  at.directions = [{ ...TESTS, text: "Merge low, or up to medium after a Careful pass." }];
  for (const withdraw of [true, false])
    for (const reload of [0, 1, 2, 3, 4]) {
      const record = task("merges by itself");
      h.tasks.updateFields(record().id, { policies: { rigor: "reviewed" } }, "firstmate");
      seedDelivery(h.tasks, record().id, { headSha: HEAD, reviewSha: HEAD, reviewVerdict: "pass" });
      const initial = owner();
      const directions = reload === 0 ? owner() : initial;
      const { yes } = await forAuthor(directions, record(), CARD);
      const receiving = reload === 1 ? owner() : directions;
      const answer = yes(`d:${TESTS.id}`);
      await receiving.offer(record(), undefined, CARD, METER_RISK, {
        ...answer,
        mergeSource: { ...answer.mergeSource, review: "medium" },
      });
      const waiting = reload === 2 ? owner() : receiving;
      expect(merges(waiting, record)).toBe(true);
      if (withdraw)
        seedDelivery(h.tasks, record().id, {
          headSha: HEAD,
          reviewSha: HEAD,
          reviewVerdict: "blocked",
        });
      expect(
        merges(reload === 3 ? owner() : waiting, record),
        `withdraw=${withdraw} reload=${reload}`,
      ).toBe(!withdraw);
    }
  await h.supervisor.disposeAll();
});

it("does not pass first-mate-only words to the author or silently bypass an unreadable ban", async () => {
  const { h, at, owner, task, merges } = harness();
  const directions = owner();
  const record = task("merges by itself");
  at.directions = [TESTS];
  const { yes } = await forAuthor(directions, record(), CARD);
  at.directions.push({ ...TESTS, id: "hidden", scope: "captain", text: "Do not merge on Friday." });
  const choice = await directions.offer(record(), undefined, CARD, METER_RISK, {
    requestMergeFacts: true,
  });
  expect(choice).toMatchObject({ choice: "ask:author" });
  await directions.offer(record(), undefined, CARD, METER_RISK, yes("project"));
  expect(merges(directions, record)).toBe(false);
  await h.supervisor.disposeAll();
});

it("only the project without directions can cover another branch not in the checkout", async () => {
  const { h, at, owner, task, merges } = harness(false);
  const directions = owner();
  for (const setting of SETTINGS) {
    const record = task(setting);
    const name = record().repoId;
    if (!name) throw new Error("Missing project");
    const checkTarget = {
      id: "review-label",
      kind: "github",
      host: "github.com",
      owner: "octo",
      name,
      number: 8,
      headSha: HEAD,
      base: "main",
      branch: "release",
      method: "squash",
      title: "Prepare the release",
      at: Date.UTC(2026, 11, 24),
    } as const;
    seedDelivery(h.tasks, record().id, { headSha: HEAD, checkTarget });
    at.directions = [];
    if (setting === "merges by itself") {
      for (const autoMerge of [undefined, false, true]) {
        await directions.offer(record(), undefined, CARD, METER_RISK, {
          autoMerge,
          requestMergeFacts: true,
        });
        expect(merges(directions, record)).toBe(true);
      }
      at.directions = [TESTS];
      expect(merges(directions, record)).toBe(false);
    }
    at.directions = [TESTS];
    expect(
      await directions.offer(record(), undefined, CARD, METER_RISK, { requestMergeFacts: true }),
    ).toMatchObject({ choice: "ask:author" });
    expect(merges(directions, record)).toBe(false);
  }
  await h.supervisor.disposeAll();
});

it("uses project policy without directions across ratings, recommendations and file availability", async () => {
  for (const files of [true, false]) {
    const { h, at, owner, task, merges } = harness(files);
    const high = {
      ...METER_RISK,
      behavior: { level: "high", why: "Changes the default." },
    } as const;
    for (const setting of SETTINGS) {
      const record = task(setting);
      for (const risk of [METER_RISK, high, undefined])
        for (const autoMerge of [true, false, undefined]) {
          at.directions = [];
          await owner().offer(record(), undefined, CARD, risk, {
            autoMerge,
            requestMergeFacts: true,
          });
          expect(
            merges(owner(), record),
            `${setting} files=${files} risk=${risk?.behavior.level} auto=${autoMerge}`,
          ).toBe(setting === "merges by itself");
          at.directions = [TESTS];
          expect(merges(owner(), record)).toBe(false);
          await owner().offer(record(), undefined, CARD, risk, { autoMerge });
          expect(merges(owner(), record)).toBe(false);
        }
    }
    await h.supervisor.disposeAll();
  }
});
