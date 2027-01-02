/**
 * Issue #4093's rules, from its ask: a draft choice "that holds until the
 * person's click, whatever Merges need a review says", "a failed read of a
 * branch's rules must no longer count as no rules: open a draft or stop", and
 * "an approved draft, and a project that merges without asking, must not mark
 * it ready without their click".
 *
 * 1. When the person asked for drafts only, the app marks that pull request
 *    ready or merges it only under the person's own merge click, whatever the
 *    project's switch, a setting, a direction, recorded words or an override.
 * 2. A pull request opens ready only when no draft was asked for and either
 *    the person's switch is off or the branch's rules were read as asking for
 *    no review.
 *
 * Bounded checks of the real opening, merge and merge gate: every combination
 * of the values below, the expected answer worked out from the values alone.
 */
import type { PullReview } from "@shared/pullReview";
import { expect, it } from "vitest";
import { setup as crew, fakeCrewmate } from "../../../tests/helpers/crewHarness";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgeChange, ForgeError, type ForgePull } from "../forge";
import type { MergeAuthorization, TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import { type MergeActor, mergeGate } from "./settleRefusals";

const HEAD = "3379ba48f52c7bb148dec39110463c4d0b280d09";
const TASK = "ab12cd34";

class DraftHost extends FakeForge {
  rules: "ask" | "none" | "unread" = "none";
  readiness: ForgePull["readiness"] = "draft";
  async reviewRequired() {
    if (this.rules === "unread") throw new ForgeError("transient", "GitHub answered 502");
    return this.rules === "ask";
  }
  override async openChange(input: Parameters<FakeForge["openChange"]>[0]) {
    const change = await super.openChange(input);
    this.change = { ...change, draft: input.draft === true };
    return this.change;
  }
  override async changeFor(branch: string) {
    const change = await super.changeFor(branch);
    return change ? { ...change, draft: this.readiness === "draft" } : null;
  }
  override async markReady(change: ForgeChange, beforeSend: () => void) {
    const ready = await super.markReady(change, beforeSend);
    this.readiness = "clean";
    return ready;
  }
  async pull(number: number): Promise<ForgePull> {
    const review: PullReview =
      this.readiness === "draft" ? { state: "none", asks: [] } : { state: "approved" };
    return {
      number,
      state: "open",
      merged: false,
      headSha: HEAD,
      base: "main",
      branch: `fm/task-${TASK}`,
      headRepo: "x/y",
      title: "fix: ship the meter",
      readiness: this.readiness,
      review,
      approvals: { by: this.readiness === "draft" ? [] : [{ name: "alice" }], changesBy: [] },
    };
  }
  /** Whatever reviewers or the base branch would notice. */
  touched() {
    return this.calls.filter((call) => /^(markReady|putIn)/.test(call));
  }
}

const SWITCHES = ["unset", "on", "off"] as const;

it("opens ready only when no draft was asked for and no rule can ask for a review, for every switch and read", async () => {
  let cases = 0;
  for (const asked of [true, false, undefined])
    for (const gate of SWITCHES)
      for (const rules of ["ask", "none", "unread"] as const) {
        const at = `asked ${asked}, switch ${gate}, rules ${rules}`;
        const forge = new DraftHost();
        forge.rules = rules;
        forge.change = null;
        const h = setup({ forge });
        await insertDirectPrTask(h.tasks, h.repos);
        if (gate !== "unset")
          h.repos.configure(h.tasks.get(TASK)?.repoId as string, { reviewGate: gate === "on" });
        const answer = await h.service.publication.open(TASK, {
          title: "fix: ship the meter",
          body: "b",
          ...(asked === undefined ? {} : { draft: asked }),
        });
        const ready = asked !== true && (gate === "off" || (gate === "unset" && rules === "none"));
        expect(forge.drafts, at).toEqual([!ready]);
        expect(answer, at).toContain(ready ? "It opened ready for review" : "It opened as a draft");
        cases++;
        await freeSpentMemory();
      }
  expect(cases).toBe(3 * 3 * 3);
}, 120_000);

/** Everything a merge can rest on: the person's click, or what stands for one. */
const GRANTS = {
  "their click": { issuer: "captain" },
  "their recorded words": { issuer: "captain", fromWords: true },
  "the project's setting": { issuer: "autonomy" },
  "a direction": { issuer: "direction" },
} as const satisfies Record<string, Partial<MergeAuthorization>>;

const grant = (id: string, issued: Partial<MergeAuthorization>): MergeAuthorization => ({
  version: 1,
  id,
  generation: 1,
  issuer: "captain",
  at: 1,
  card: { id: "merge-card", offerId: "offer", actionId: "merge" },
  target: {
    repoId: "meter",
    host: "github.com",
    owner: "x",
    name: "y",
    prNumber: 23,
    branch: `fm/task-${TASK}`,
    delivery: "direct-pr",
    method: "squash",
  },
  approvedHead: HEAD,
  lineage: [],
  proceedWithOpen: false,
  status: "standing",
  ...issued,
});

it("marks an asked draft ready or merges it only on the person's click, for every grant, place, switch and state", async () => {
  let cases = 0;
  let sent = 0;
  for (const asked of [true, false])
    for (const [name, issued] of Object.entries(GRANTS))
      for (const place of ["standing", "queued", "ended"] as const)
        for (const gate of SWITCHES)
          for (const readiness of ["draft", "clean"] as const) {
            const at = `${asked ? "asked" : "not asked"}, ${name} ${place}, switch ${gate}, ${readiness}`;
            const forge = new DraftHost();
            forge.readiness = readiness;
            forge.states = ["success"];
            forge.change = {
              ...forge.opened,
              number: 23,
              headSha: HEAD,
              branch: `fm/task-${TASK}`,
              draft: readiness === "draft",
            };
            const h = setup({ forge });
            await insertDirectPrTask(h.tasks, h.repos);
            if (gate !== "unset")
              h.repos.configure(h.tasks.get(TASK)?.repoId as string, {
                reviewGate: gate === "on",
              });
            const running = grant("running", issued);
            const delivery: Partial<TaskDelivery> = {
              prNumber: 23,
              headSha: HEAD,
              reviewDraft: { number: 23, draft: true },
              ...(asked ? { draftAsked: true } : {}),
              mergeAuthorization:
                place === "standing"
                  ? running
                  : place === "queued"
                    ? { ...grant("another", {}), queued: [running] }
                    : { ...running, status: "consumed" },
            };
            seedDelivery(h.tasks, TASK, delivery);
            await h.service.checks.run(TASK);
            const answer = await h.service.merges.merge(TASK, {
              head: HEAD,
              prNumber: 23,
              approval: "running",
              issuer: issued.issuer,
              unattended: name !== "their click",
              beforeDispatch: () => undefined,
            });
            const clicked = name === "their click" && place !== "ended";
            if (asked && !clicked) {
              expect(forge.touched(), at).toEqual([]);
              expect(answer, at).toMatchObject({ ok: false, stop: "draft" });
              expect(answer.text, at).toContain("the person asked for drafts only");
            } else {
              expect(forge.touched().length, at).toBeGreaterThan(0);
              sent++;
            }
            cases++;
            await freeSpentMemory();
          }
  expect(cases).toBe(2 * 4 * 3 * 3 * 2);
  // Every case not asked for, and the click standing or queued where it was.
  expect(sent).toBe(4 * 3 * 3 * 2 + 2 * 3 * 2);
}, 180_000);

it("lets only the person's click through the merge gate, for every setting, override and direction", () => {
  const h = crew(fakeCrewmate());
  seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: scratchDir("infinitary-asked-draft-"),
    origin: "https://github.com/octo/meter.git",
    delivery: "direct-pr",
  });
  let cases = 0;
  for (const asked of [true, false])
    for (const setting of [true, false])
      for (const told of [true, false])
        for (const direction of ["none", "merge", "ask", "checking"] as const)
          for (const mode of ["merge-pr", "land"] as const) {
            const id = `meter-${cases}`;
            seedTask(h.tasks, { id, title: "Fix", status: "idle", repoId: "meter", branch: id });
            seedDelivery(h.tasks, id, {
              headSha: HEAD,
              ...(asked ? { draftAsked: true } : {}),
              ...(told
                ? {
                    override: {
                      words: "Merge it once it is green.",
                      holds: ["asks-first"],
                      until: "task",
                      head: HEAD,
                      at: 1,
                    },
                  }
                : {}),
            });
            const record = h.tasks.get(id);
            if (!record) throw new Error(`No task ${id}`);
            for (const actor of ["captain", "firstmate", "app"] satisfies MergeActor[]) {
              const refused = mergeGate(
                {
                  tasks: h.tasks,
                  repos: h.repos,
                  cards: h.supervisor.cards,
                  taskDelivery: () => "direct-pr",
                  taskAutonomy: () => setting,
                  mergeDecision: () =>
                    direction === "checking"
                      ? "checking"
                      : direction === "none"
                        ? undefined
                        : {
                            row: 1,
                            version: "merge1",
                            stateSha: "",
                            contextSha: "",
                            head: HEAD,
                            choice: `${direction}:d:d-meter`,
                            direction: { id: "d-meter", revision: 1, words: "Merge meter fixes" },
                          },
                },
                record,
                mode,
                actor,
                undefined,
                direction === "merge" ? { head: HEAD, decision: 1 } : { head: HEAD },
              );
              const at = `asked ${asked}, setting ${setting}, told ${told}, ${direction}, ${mode}, ${actor}`;
              if (actor === "captain") expect(refused, at).toBeUndefined();
              else if (asked) {
                expect(refused?.text, at).toContain("the person asked for drafts only");
                expect(refused?.text, at).toContain("neither words nor an override do");
              } else if (actor === "firstmate" && told) expect(refused, at).toBeUndefined();
              else expect(refused?.text ?? "", at).not.toContain("drafts only");
            }
            cases++;
          }
  expect(cases).toBe(2 * 2 * 2 * 4 * 2);
}, 60_000);
