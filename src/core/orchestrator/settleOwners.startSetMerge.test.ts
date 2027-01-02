import type { AuthorMerge } from "@shared/authorMerge";
import { directionAsksIn } from "@shared/knowledge";
import { describe, expect, it, vi } from "vitest";
import { CONFIRMED } from "../../../tests/helpers/confirmedDirections";
import {
  completionBody,
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  METER_RISK,
  SETTLE_MERGE,
  type SetupExtras,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { APPROVED, approved, gitRepo } from "../../../tests/helpers/crewHarnessGit";
import { recommend } from "../../../tests/helpers/mergeAuthor";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { DecisionStore } from "../storage/decisionStore";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

const FIXES = {
  id: "d-meter-fixes",
  text: "In meter, a pull request that is only one of these merges on its own once all its checks pass: 1. A fix for a held batch. 2. Tests added or repaired, never weakened. Everything else asks first.",
  revision: 2,
  origin: "captain-turn" as const,
  heard: { from: "turn" as const },
  scope: "meter",
};

/** Recorded in the directions store while an approval waits. */
const NEW = { id: "d-meter-new", text: "In meter, never merge anything yourself." };

const DOCS = {
  ...FIXES,
  id: "d-meter-docs",
  text: "In meter, ask me before merging any change to the docs.",
  revision: 3,
};

function directionsRead() {
  let knowledge: KnowledgeService | undefined;
  const directions = (): MergeDirection[] => [
    FIXES,
    DOCS,
    ...(knowledge?.directions.standing({ kind: "firstmate", origin: "agent", canCreate: false }) ??
      []),
  ];
  let on = false;
  const decide = vi.fn(async () => {
    throw new Error("Unexpected model call");
  });
  const extras = {
    mergeDecision: (db) => ({
      models: { allowsUse: () => on, switchMark: () => 0, decide },
      ledger: new DecisionStore(db),
      words: () => "Repair the held batch",
      directions,
    }),
    knowledge: (registry) => {
      knowledge = new KnowledgeService({
        projects: { get: (id) => registry.get(id), list: () => registry.list() },
      });
      return knowledge;
    },
    copiesOf: () =>
      ({
        fileStats: async () => [{ path: "src/meter/batch.ts", status: "M", added: 6, deleted: 2 }],
      }) as unknown as ComputerCopiesSide,
  } satisfies SetupExtras;
  const record = (scope: string) =>
    knowledge?.directions.change(
      {
        op: "add",
        ...NEW,
        scope,
        reason: "The captain said so.",
        heard: { from: "turn" },
      },
      CONFIRMED,
    );
  const turnOn = () => {
    on = true;
  };
  return { extras, record, turnOn, decide };
}

async function offered({
  waiting = false,
  project = false,
  cited = FIXES.revision,
  under = project ? "project" : `d:${FIXES.id}`,
}: {
  waiting?: boolean;
  project?: boolean;
  cited?: number;
  under?: string;
} = {}) {
  const read = directionsRead();
  const h = await approved(read.extras);
  if (project) h.repos.configure(h.tasks.get(h.taskId)?.repoId ?? "", { autonomy: true });
  else
    h.tasks.updateFields(
      h.taskId,
      {
        policies: {
          autonomy: true,
          autonomyDirection: { id: FIXES.id, revision: cited, item: "1" },
        },
      },
      "firstmate",
    );
  read.turnOn();
  // The fixture's first card went up before the task was set to merge by
  // itself; an open merge card for the same pull request would supersede the
  // app's approval of the new one.
  h.supervisor.closeCard(h.card.id, { kind: "crewmate", taskId: h.taskId }, "replaced");
  await h.supervisor.steer.steerCrewmate(h.taskId, "show the merge card again");
  // Another settle holding the task keeps the app's approval standing, as a place in line does.
  const settling = waiting ? h.supervisor.settling.locks.claim(h.taskId, "merge-pr") : undefined;
  const record = () => read.record(h.tasks.get(h.taskId)?.repoId ?? "");
  const send = (input: AuthorMerge) => h.emit("Ready to merge the batch fix", input);
  if (under) await recommend(send, under);
  else await send({ autoMerge: false });
  expect(read.decide).not.toHaveBeenCalled();
  h.crewmate.finishPrompt();
  await tick();
  const card = () => h.cards().find((entry) => entry.title === "Ready to merge the batch fix");
  return { h, card, record, settling };
}

/** The directions a card marks with the revision its host read. */
const marked = (body = "") => directionAsksIn(body).filter((ask) => ask.revision !== undefined);

describe("a task set at its start to merge by itself under a direction", () => {
  it("merges at green on an author yes for the cited item and names the direction and item on its card", async () => {
    const { h, card } = await offered();
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    expect(card()?.body).toContain(
      "Set by your first mate at the start, from item 1 of your direction d:d-meter-fixes.",
    );
  });

  it.each([{ under: "" }, { under: `d:${DOCS.id}` }, { under: "project" }, { cited: 1 }])(
    "keeps the captain’s click when the source fails: %j",
    async (options) => {
      const { h, card } = await offered(options);
      expect(h.forge.merges).toEqual([]);
      expect(card()?.actions.some((a) => a.effect?.kind === "merge")).toBe(true);
      if (!options.cited)
        expect(marked(card()?.body)).toContainEqual({
          id: `d:${FIXES.id}`,
          revision: FIXES.revision,
        });
    },
  );

  // INF-20428, the captain's pick "Give the buttons back, and say why the approval ended": the
  // card the app took kept saying it merges on its own, with no button, until a new card came.
  it.each([false, true])(
    "returns a pending approval to the captain after a new ban, and honors their click (project: %s)",
    async (project) => {
      const { h, card, record, settling } = await offered({ waiting: true, project });
      h.forge.states = ["pending"];
      settling?.release();
      for (let i = 0; i < 20; i++) await tick();
      expect(h.authorization()).toMatchObject({ status: "standing", issuer: "autonomy" });
      expect(card()?.actions).toEqual([]);
      expect(card()?.body).toContain("Merges on its own");
      record();
      await vi.waitFor(() => expect(h.authorization()?.reassess).toBeDefined());
      expect(h.forge.merges).toEqual([]);
      const request = h.authorization()!.reassess!.id;
      const facts = await h.supervisor.crewmateCards.recommendAgain(h.taskId, request, {
        requestMergeFacts: true,
      });
      expect(facts).toContain(NEW.text);
      await h.supervisor.crewmateCards.recommendAgain(h.taskId, request, { autoMerge: false });
      await endTurn(h.crewmate, h.taskId);
      await h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
      await vi.waitFor(() => expect(h.authorization()).toMatchObject({ status: "revoked" }));
      await vi.waitFor(() =>
        expect(card()?.actions.some((action) => action.effect?.kind === "merge")).toBe(true),
      );
      expect(card()?.body).not.toContain("Merges on its own");
      expect(card()?.body).toContain("The app's approval of this merge ended:");
      expect(card()?.body).toContain("The PR is ready.");
      h.forge.states = ["success"];
      const merge = card()?.actions.find((action) => action.effect?.kind === "merge");
      h.supervisor.cardActions.act(card()?.id ?? "", merge?.id ?? "");
      await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    },
  );
});

describe("a project that merges by itself where the app keeps no approval", () => {
  it.each([true, false])(
    "rechecks the author’s facts before dispatch with a new direction: %s",
    async (changed) => {
      const project = gitRepo("meter");
      const read = directionsRead();
      const crewmate = fakeCrewmate();
      const mergePullRequest = vi.fn(async () => ({ ok: true, text: "Change #7 is in." }));
      const { supervisor, tasks, repos, specs, cards } = setup(crewmate, {
        ...read.extras,
        mergePullRequest,
      });
      try {
        const { repo } = await repos.setup({
          kind: "adopt",
          path: project.dir,
          name: project.name,
        });
        repos.configure(repo.id, { delivery: "direct-pr", autonomy: true });
        const { taskId } = await supervisor.intake.commission({
          title: "Repair the held batch",
          intent: intentOf("repair the held batch"),
          repoId: repo.id,
        });
        await tick();
        seedDelivery(tasks, taskId, { headSha: APPROVED });
        read.turnOn();
        await recommend(
          (input) =>
            specs[0]?.onCard?.({
              ...input,
              riskDeclaration: METER_RISK,
              requiredActions: [],
              title: "Ready to merge the batch fix",
              body: completionBody("<p>The batch fix passes its checks.</p>"),
              actions: [{ id: "ship", label: "Ship it", default: true, effect: SETTLE_MERGE }],
            }),
          "project",
        );
        const waiting = () => tasks.get(taskId)?.pendingSettle;
        await vi.waitFor(() => expect(waiting()).toMatchObject({ actor: "app" }));
        if (changed) read.record(repo.id);
        await tick();
        crewmate.finishPrompt();
        await vi.waitFor(() => expect(waiting()).toBeFalsy());
        for (let i = 0; i < 20; i++) await tick();
        expect(mergePullRequest).toHaveBeenCalledTimes(changed ? 0 : 1);
        if (changed)
          expect(
            cards()
              .find((card) => card.taskId === taskId)
              ?.actions.some((action) => action.effect?.kind === "merge"),
          ).toBe(true);
      } finally {
        project.dispose();
      }
    },
  );
});
