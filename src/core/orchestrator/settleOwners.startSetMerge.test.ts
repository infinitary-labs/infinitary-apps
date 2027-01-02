import type { AuthorMerge } from "@shared/authorMerge";
import { EMPTY_BATCH_RECORD } from "@shared/batches";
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
import {
  APPROVED,
  approved,
  gitRepo,
  REPAIRED,
  repair,
  repairTurn,
} from "../../../tests/helpers/crewHarnessGit";
import { recommend } from "../../../tests/helpers/mergeAuthor";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { declared, withdrawnFix } from "../batches/repairSet";
import type { ComputerCopiesSide } from "../computers/copies";
import { type MergeDirection, mergeDirectionOf } from "../decisions/mergeQuestion";
import { KnowledgeService } from "../knowledge/knowledgeService";
import { DecisionStore } from "../storage/decisionStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { Scheduler } from "./scheduler";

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
  const active: MergeDirection[] = [FIXES, DOCS];
  const facts = { login: "first" };
  const directions = (repo: string): MergeDirection[] => [
    ...active,
    ...(knowledge?.directions.forMerges(repo).map(mergeDirectionOf) ?? []),
  ];
  let on = false;
  let changed: (() => void) | undefined;
  const decide = vi.fn(async () => {
    throw new Error("Unexpected model call");
  });
  const extras = {
    mergeDecision: (db) => ({
      models: { allowsUse: () => on, switchMark: () => 0, decide },
      onUsesChanged: (listener) => {
        changed = listener;
        return () => {
          changed = undefined;
        };
      },
      ledger: new DecisionStore(db),
      words: () => "Repair the held batch",
      directions,
      mergingLogin: () => facts.login,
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
  const turnOn = (enabled = true) => {
    on = enabled;
    changed?.();
  };
  const rows = () => {
    if (!knowledge) throw new Error("Missing directions store");
    return knowledge.directions;
  };
  return { extras, record, turnOn, decide, active, facts, rows };
}

async function offered({
  waiting = false,
  project = false,
  alone = false,
  scheduled = false,
  enabled = true,
  cited = FIXES.revision,
  under = project ? "project" : `d:${FIXES.id}`,
}: {
  waiting?: boolean;
  project?: boolean;
  alone?: boolean;
  scheduled?: boolean;
  enabled?: boolean;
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
  if (alone) read.active.length = 0;
  if (project) h.tasks.delivery.recordChangeEvidence(h.taskId, { prBase: "main" });
  let changeSchedule: (() => void) | undefined;
  if (scheduled) {
    const scheduler = new Scheduler({
      store: new ScheduleStore(h.db),
      notify: () => {},
      broadcastEvent: () => {},
    });
    h.supervisor.bindRuleNotes(scheduler);
    const daily = { kind: "daily" as const, hour: 2, minute: 0, timeZone: "UTC" };
    const rule = scheduler.create(daily, "Review the batch", true, "Daily");
    h.tasks.capture.saveStartedRun(h.taskId, {
      kind: "automation",
      ruleId: rule.id,
      name: "Daily",
      run: 1,
    });
    changeSchedule = () => {
      scheduler.update(rule.id, { spec: { ...daily, hour: 4 } }, {});
    };
  }
  read.turnOn(enabled);
  // The fixture's first card went up before the task was set to merge by
  // itself; an open merge card for the same pull request would supersede the
  // app's approval of the new one.
  h.supervisor.closeCard(h.card.id, { kind: "crewmate", taskId: h.taskId }, "replaced");
  await h.supervisor.steer.steerCrewmate(h.taskId, "show the merge card again");
  // Another settle holding the task keeps the app's approval standing, as a place in line does.
  const settling = waiting ? h.supervisor.settling.locks.claim(h.taskId, "merge-pr") : undefined;
  const record = () => read.record(h.tasks.get(h.taskId)?.repoId ?? "");
  const send = (input: AuthorMerge) => h.emit("Ready to merge the batch fix", input);
  if (alone) await send({ requestMergeFacts: true });
  else if (under) await recommend(send, under);
  else await send({ autoMerge: false });
  expect(read.decide).not.toHaveBeenCalled();
  h.crewmate.finishPrompt();
  await tick();
  const card = () => h.cards().find((entry) => entry.title === "Ready to merge the batch fix");
  return { h, card, record, settling, read, changeSchedule };
}

async function waiting(
  project: boolean,
  alone = false,
  under?: string,
  scheduled = false,
  enabled = true,
) {
  const at = await offered({ waiting: true, project, alone, under, scheduled, enabled });
  const { h } = at;
  h.forge.states = ["pending"];
  at.settling?.release();
  await vi.waitFor(() => {
    expect(h.authorization()).toMatchObject({ status: "standing", waiting: { on: "checks" } });
    expect(h.supervisor.settling.locks.holder(h.taskId)).toBeUndefined();
  });
  const run = () => h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
  const task = () => {
    const record = h.tasks.get(h.taskId);
    if (!record) throw new Error("Missing test task");
    return record;
  };
  return { ...at, run, task };
}

it.each([true, false])(
  "holds a waiting approval for an unmarked private revision, not for a greeting (project: %s)",
  async (project) => {
    const { h, read, run, task } = await waiting(project, project);
    const rows = read.rows();
    const id = h.authorization()?.id;
    rows.change(
      {
        op: "add",
        id: "hello",
        scope: "captain",
        text: "Use a short greeting.",
        reason: "Greeting",
      },
      CONFIRMED,
    );
    await tick();
    await run();
    expect(h.authorization()).toMatchObject({ id, status: "standing" });
    const current = () => h.supervisor.mergeDirections?.current(task(), undefined, APPROVED);
    expect(current()).toBe("checking");
    expect(h.opWakes.map((w) => w.wake.facts.kind)).toContain("merge-scope-needed");
    expect(h.authorization()?.reassess).toBeUndefined();
    rows.markPrivateMerge("hello", 1, true);
    await tick();
    expect(current()).toMatchObject({ choice: project ? "none" : "merge:d:d-meter-fixes" });
    expect(h.authorization()).toMatchObject({ id, status: "standing" });
    rows.markPrivateMerge("hello", 1, false);
    await vi.waitFor(() => expect(h.authorization()?.status).toBe("revoked"));
    expect(h.forge.merges).toEqual([]);
  },
);

it.each(["care", "review", "account", "schedule", "retire", "pending", "update"])(
  "keeps the waiting project decision without directions after %s changes",
  async (change) => {
    const { h, read, run, task, changeSchedule } = await waiting(
      true,
      change !== "retire" && change !== "pending",
      `d:${FIXES.id}`,
      change === "schedule",
    );
    const id = h.authorization()?.id;
    if (change === "care")
      h.tasks.updateFields(h.taskId, { policies: { rigor: "standard" } }, "firstmate");
    if (change === "review")
      seedDelivery(h.tasks, h.taskId, { reviewSha: APPROVED, reviewVerdict: "pass" });
    if (change === "account") read.facts.login = "replacement";
    if (change === "schedule") {
      if (!changeSchedule) throw new Error("No daily schedule");
      changeSchedule();
    }
    if (change === "update") {
      const store = new DecisionStore(h.db);
      const target = h.supervisor.mergeDirections?.ledgerTarget(task());
      const old = target ? store.merge(h.taskId, target) : undefined;
      if (!target || !old?.digest) throw new Error("Missing project receipt");
      const { route: _route, ...parts } = old.digest.parts;
      store.recordMerge(h.taskId, target, Date.now(), {
        ...old,
        contextSha: "before",
        version: "merge17+reading13",
        digest: { parts, directions: [] },
      });
    }
    if (change === "pending") {
      read.facts.login = "replacement";
      await run();
      await tick();
      const request = h.authorization()?.reassess?.id;
      if (!request) throw new Error("No request for the new account");
      const heard = [
        ...h.crewmate.promptCalls,
        ...h.crewmate.steer.mock.calls.map((call) => String(call[0])),
      ];
      expect(heard.join("\n")).toContain(request);
    }
    read.active.length = 0;
    if (change === "pending") await endTurn(h.crewmate, h.taskId);
    await run();
    expect(h.authorization()).toMatchObject({ id, issuer: "autonomy", status: "standing" });
    expect(h.authorization()?.reassess).toBeUndefined();
    h.forge.states = ["success"];
    await run();
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
  },
);

it.each(["declare and withdraw", "select another pull", "turn on", "turn off"])(
  "keeps the project’s waiting version: %s",
  async (change) => {
    const { h, read, run, task } = await waiting(
      true,
      change !== "turn off",
      "project",
      false,
      change !== "turn on",
    );
    const id = h.authorization()?.id;
    const repo = task().repoId;
    if (!repo) throw new Error("Missing project");
    if (change === "declare and withdraw") {
      const batch = declared(EMPTY_BATCH_RECORD, h.taskId, APPROVED);
      h.repos.recordBatch(repo, batch);
      expect(h.repos.get(repo)?.batch?.repairSet?.fixes).toContainEqual({
        taskId: h.taskId,
        boundCommit: APPROVED,
      });
      await run();
      expect(h.authorization()).toMatchObject({ id, status: "standing" });
      h.repos.recordBatch(repo, withdrawnFix(batch, h.taskId).record);
    } else if (change === "select another pull") {
      h.forge.referencedBranch = "inf/another";
      h.forge.headSha = "another001";
      const changeFor = h.forge.changeFor.bind(h.forge);
      h.forge.changeFor = async (branch) => {
        const pull = await changeFor(branch);
        return pull && branch === "inf/another"
          ? { ...pull, number: 8, url: "https://github.com/o/r/pull/8", base: "main" }
          : pull;
      };
      await h.checkService.checkTool.checkForCrew(h.taskId, { pull: 8 });
      expect(task().delivery?.checkTarget).toMatchObject({ number: 8, headSha: "another001" });
      await h.checkService.checkTool.checkForCrew(h.taskId, {});
      expect(task().delivery).toMatchObject({
        checkTarget: { number: 8 },
        prNumber: 8,
        headSha: "another001",
      });
      h.forge.referencedBranch = undefined;
      h.forge.headSha = APPROVED;
    } else if (change === "turn on") {
      expect(h.authorization()?.questionHead).toBeUndefined();
      read.turnOn();
    } else {
      read.facts.login = "replacement";
      await run();
      await tick();
      expect(h.authorization()?.reassess).toBeDefined();
      read.turnOn(false);
      await endTurn(h.crewmate, h.taskId);
    }
    await run();
    await tick();
    expect(h.authorization()).toMatchObject({
      id,
      status: "standing",
      issuer: "autonomy",
      approvedHead: APPROVED,
      target: { prNumber: 7 },
    });
    expect(h.authorization()?.reassess).toBeUndefined();
    expect(h.forge.merges).toEqual([]);
    h.forge.states = ["success"];
    await run();
    await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    expect(task().delivery).toMatchObject({ prNumber: 7, prBase: "main" });
  },
);

it("turns on the merge use at the covered repair, not the first approval or a later push", async () => {
  const { h, read, task, run } = await waiting(true, true, "project", false, false);
  const id = h.authorization()?.id;
  expect(h.authorization()?.questionHead).toBeUndefined();
  await repairTurn(h, async () => {
    h.forge.headSha = REPAIRED;
    await h.declare(repair("none"));
  });
  await vi.waitFor(() => expect(h.supervisor.settling.locks.holder(h.taskId)).toBeUndefined());
  expect(h.authorization()).toMatchObject({
    id,
    status: "standing",
    approvedHead: APPROVED,
    lineage: [{ toHead: REPAIRED }],
  });
  const record = task();
  if (!record.delivery) throw new Error("No delivery after the repair");
  expect(record.delivery.headSha).toBe(REPAIRED);
  read.turnOn();
  const owner = h.supervisor.mergeDirections;
  if (!owner) throw new Error("Missing merge use");
  expect(owner.current(task(), undefined, APPROVED)).toMatchObject({ choice: "ask:author" });
  expect(
    owner.current(
      { ...record, delivery: { ...record.delivery, headSha: "outside" } },
      undefined,
      "outside",
    ),
  ).toMatchObject({ choice: "ask:author" });
  expect(owner.current(task(), undefined, REPAIRED)).toBeUndefined();
  await run();
  expect(h.authorization()).toMatchObject({ id, status: "standing" });
  h.forge.states = ["success"];
  await run();
  await vi.waitFor(() => expect(h.forge.merges).toEqual([REPAIRED]));
});

it("ends a direction grant as soon as the merge use turns off", async () => {
  const { h, read } = await waiting(true, false, `d:${FIXES.id}`);
  expect(h.authorization()?.issuer).toBe("direction");
  read.turnOn(false);
  await vi.waitFor(() => expect(h.authorization()?.status).toBe("invalidated"));
  expect(h.forge.merges).toEqual([]);
});

it.each(["yes", "no", "other", "paused", "retired"])(
  "reassesses only the original start direction at its new revision: %s",
  async (reply) => {
    const { h, read, run } = await waiting(false);
    const id = h.authorization()?.id;
    const revised = { ...FIXES, text: `${FIXES.text} Only for meter.`, revision: 3 };
    if (reply === "retired") read.active.shift();
    else read.active[0] = reply === "paused" ? { ...revised, heard: undefined } : revised;
    await run();
    await tick();
    if (reply === "paused" || reply === "retired") {
      expect(h.authorization()?.reassess).toBeUndefined();
    } else {
      const request = h.authorization()?.reassess?.id;
      if (!request) throw new Error("No request for the new revision");
      const send = (a: AuthorMerge) =>
        h.supervisor.crewmateCards.recommendAgain(h.taskId, request, a);
      if (reply === "no") await send({ autoMerge: false });
      else await recommend(send, `d:${reply === "other" ? DOCS.id : FIXES.id}`);
      await endTurn(h.crewmate, h.taskId);
      await run();
    }
    if (reply === "yes") {
      expect(h.authorization()).toMatchObject({ id, status: "standing" });
      expect(h.authorization()?.reassess).toBeUndefined();
      h.forge.states = ["success"];
      await run();
      await vi.waitFor(() => expect(h.forge.merges).toEqual([APPROVED]));
    } else {
      expect(h.authorization()?.status).toBe("revoked");
      expect(h.forge.merges).toEqual([]);
    }
  },
);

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
