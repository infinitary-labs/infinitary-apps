import { describe, expect, it } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  METER_RISK,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { forAuthor, recommend } from "../../../tests/helpers/mergeAuthor";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ComputerCopiesSide } from "../computers/copies";
import type { MergeDirection } from "../decisions/mergeQuestion";
import { DecisionStore } from "../storage/decisionStore";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";

const HEAD = "99bc74afcc3dfa0f17f910c8a899325e5438d253";
const KINDS: MergeDirection = {
  id: "d-meter-kinds",
  text: "In meter, a pull request that is only one of these merges on its own once all its checks pass: 1. Tests added or repaired, never weakened. 2. A repo rule change. Everything else stays ask-first.",
  revision: 11,
  origin: "captain-turn",
  heard: { from: "turn" },
  scope: "meter",
};
const CARD = { title: "Read a held record without waiting", body: "<p>One repaired test.</p>" };
/** The answer's version before the update: the merge question's served bytes, then the reading's. */
const EARLIER = "merge14-10239f34028e+reading11";

function meter() {
  const at = { direction: KINDS };
  let ledger: DecisionStore | undefined;
  const crew = fakeCrewmate();
  const h = setup(crew, {
    mergeDecision: (db) => {
      ledger = new DecisionStore(db);
      return {
        ledger,
        words: () => "Repair the hanging test.",
        directions: () => [at.direction],
        models: {
          allowsUse: () => true,
          switchMark: () => 0,
          decide: async () => {
            throw new Error("Must not revive the previous question");
          },
        },
      };
    },
    copiesOf: () =>
      ({
        fileStats: async () => [{ path: "src/meter.test.ts", status: "M", added: 9, deleted: 4 }],
      }) as unknown as ComputerCopiesSide,
  });
  const owner = h.supervisor.mergeDirections;
  if (!ledger || !owner) throw new Error("No merge directions");
  const store = ledger;
  const project = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-meter-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "queue-pr",
  });
  let count = 0;
  const task = (startSet: boolean) => {
    const id = `freeze-${count++}`;
    seedTask(h.tasks, {
      id,
      title: "A held record's test hangs",
      status: "idle",
      repoId: project.id,
      branch: `inf/${id}`,
    });
    if (startSet)
      h.tasks.updateFields(
        id,
        {
          policies: {
            autonomy: true,
            autonomyDirection: { id: KINDS.id, revision: KINDS.revision, item: "1" },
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
  /** A task whose approval stands on the answer the version before the update gave. */
  const approvedBefore = (issuer: "direction" | "autonomy", rated = false) => {
    const record = task(issuer === "autonomy");
    const { id } = record();
    const direction = { id: KINDS.id, revision: KINDS.revision, words: at.direction.text };
    const target = owner.ledgerTarget(record());
    if (!target) throw new Error(`No target for ${id}`);
    const { row } = store.recordMerge(id, target, 1, {
      head: HEAD,
      version: EARLIER,
      stateSha: "before",
      contextSha: "before",
      choice: `merge:d:${KINDS.id}`,
      outcome: "answered",
      answer: { value: `merge:d:${KINDS.id}`, outcome: "answered", detail: "p=0.67" },
      card: {
        title: CARD.title,
        text: "One repaired test.",
        ...(rated ? { risk: METER_RISK } : {}),
      },
      direction,
      ...(issuer === "autonomy"
        ? { start: { id: KINDS.id, revision: KINDS.revision, item: "1" } }
        : {}),
    });
    seedDelivery(h.tasks, id, {
      headSha: HEAD,
      mergeAuthorization: standingApproval({
        issuer,
        approvedHead: HEAD,
        target: {
          ...standingApproval().target,
          repoId: project.id,
          owner: "octo",
          branch: `inf/${id}`,
          prNumber: undefined,
        },
        ...(issuer === "direction"
          ? { direction: { ...direction, head: HEAD, row, cardId: "card-done" } }
          : { questionHead: HEAD }),
      }),
    });
    return record;
  };
  const settle = async (id: string) => {
    await h.supervisor.settling.kept.runMergeAuthorization(id);
    // An answer that keeps the approval runs it again under every gate, once this run ended.
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const status = (id: string) => h.tasks.get(id)?.delivery?.mergeAuthorization?.status;
  return { h, at, owner, task, approvedBefore, settle, status, crew };
}

it.each(["autonomy", "direction"] as const)(
  "does not turn an old %s model receipt into a new author yes",
  async (issuer) => {
    const { h, owner, approvedBefore, settle, status } = meter();
    const record = approvedBefore(issuer);
    expect(status(record().id)).toBe("standing");
    expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
    await settle(record().id);
    expect(status(record().id)).toBe(issuer === "direction" ? "invalidated" : "revoked");
    await h.supervisor.disposeAll();
  },
);

describe("upgrading a rated merge", () => {
  fakeCrewTimersEachTest();
  it.each([true, false])(
    "renews the batch change while another pull is selected: yes=%s",
    async (yes) => {
      const { h, owner, at, task, settle, status, crew } = meter();
      try {
        const record = task(false);
        const { id, branch } = record();
        h.tasks.turns.setSessionFile(id, `/tmp/${id}.jsonl`);
        const offer = await forAuthor(owner, record(), CARD);
        expect(offer.facts.batchDelivery).toBe(true);
        const first = await owner.offer(
          record(),
          undefined,
          CARD,
          METER_RISK,
          offer.yes(`d:${KINDS.id}`),
        );
        if (!first?.direction) throw new Error("Expected a direction grant");
        const approval = standingApproval({
          issuer: "direction",
          approvedHead: HEAD,
          target: {
            ...standingApproval().target,
            repoId: "meter",
            owner: "octo",
            branch,
            prNumber: undefined,
          },
          direction: { ...first.direction, head: HEAD, row: first.row, cardId: "card-done" },
        });
        seedDelivery(h.tasks, id, { mergeAuthorization: approval });
        const other = {
          id: "batch",
          number: 31,
          host: "github.com",
          kind: "github" as const,
          owner: "octo",
          name: "meter",
          branch: "infinitary-batch/meter",
          base: "main",
          method: "squash" as const,
          headSha: "another001",
          title: "Batch",
          at: Date.now(),
        };
        seedDelivery(h.tasks, id, {
          mergeReviews: [other],
          checkTarget: other,
          prNumber: other.number,
          prBase: other.base,
          headSha: other.headSha,
        });
        at.direction = {
          ...KINDS,
          revision: KINDS.revision + 1,
          text: `${KINDS.text} No skipped tests.`,
        };
        await settle(id);
        await tick();
        const request = record().delivery?.mergeAuthorization?.reassess?.id;
        if (!request) throw new Error("Missing batch reassessment");
        const answer = (a: import("@shared/authorMerge").AuthorMerge) =>
          h.supervisor.crewmateCards.recommendAgain(id, request, a);
        if (yes) {
          await recommend(answer, `d:${KINDS.id}`);
          expect(record().delivery?.mergeAuthorization).toMatchObject({
            id: approval.id,
            status: "standing",
            direction: { revision: at.direction.revision, head: HEAD },
          });
          expect(record().delivery?.mergeAuthorization?.reassess).toBeUndefined();
          expect(owner.current(record(), undefined, HEAD)).toMatchObject({
            choice: `merge:d:${KINDS.id}`,
          });
          expect(record().delivery?.checkTarget?.number).toBe(other.number);
        } else {
          await answer({ autoMerge: false });
          await endTurn(crew, id);
          await settle(id);
          expect(status(id)).toBe("invalidated");
        }
      } finally {
        await h.supervisor.disposeAll();
      }
    },
  );

  it.each(["autonomy", "direction"] as const)(
    "asks again on a rated %s approval across the update without accepting the old answer",
    async (issuer) => {
      for (const yes of [true, false]) {
        const { h, owner, approvedBefore, settle, status, crew } = meter();
        try {
          const record = approvedBefore(issuer, true);
          const { id } = record();
          h.tasks.turns.setSessionFile(id, `/tmp/${id}.jsonl`);
          const held = () => {
            const kept = record().delivery?.mergeAuthorization;
            if (!kept) throw new Error("Missing approval");
            return kept;
          };
          const before = held().id;
          expect(owner.current(record())).toMatchObject({ choice: "ask:author" });
          await settle(id);
          await tick();
          expect(held()).toMatchObject({
            id: before,
            status: "standing",
            reassess: { id: expect.any(String) },
          });
          const request = held().reassess?.id;
          if (!request) throw new Error("Missing reassessment request");
          expect(crew.promptCalls.join("\n")).toContain(request);
          const answer = (a: import("@shared/authorMerge").AuthorMerge) =>
            h.supervisor.crewmateCards.recommendAgain(id, request, a);
          if (yes) {
            await recommend(answer, `d:${KINDS.id}`);
            expect(held().id).toBe(before);
            expect(held().reassess).toBeUndefined();
            expect(owner.current(record())).toMatchObject({
              version: "author1",
              choice: `merge:d:${KINDS.id}`,
            });
          } else {
            await answer({ autoMerge: false });
            await endTurn(crew, id);
            await settle(id);
            expect(status(id)).toBe(issuer === "direction" ? "invalidated" : "revoked");
          }
        } finally {
          await h.supervisor.disposeAll();
        }
      }
    },
  );
});
