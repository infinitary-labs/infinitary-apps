import { describe, expect, it, vi } from "vitest";
import { BRANCH, HEAD, home, REPO, TASK } from "../../../tests/helpers/ownBatchChangeHome";
import { standingApproval } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

// Issue #4093: "Give open and merge-card a draft choice that holds until the
// person's click". A batched change opens no pull request of its own, so the
// click is what puts it in line.
describe("a batched change whose person asked for drafts only", () => {
  async function asked() {
    const at = home();
    await at.confirmed();
    at.tasks.delivery.recordChangeEvidence(TASK, { draftAsked: true });
    const tried = vi.spyOn(at.batches, "tryEarly");
    const merge = (given: { fromWords?: true } = {}) => {
      const approval = standingApproval({
        target: {
          repoId: REPO,
          host: "github.com",
          owner: "acme",
          name: "meter",
          branch: BRANCH,
          delivery: "direct-pr",
          method: "squash",
        },
        approvedHead: HEAD,
        ...given,
      });
      seedDelivery(at.tasks, TASK, { mergeAuthorization: approval });
      return at.service.merges.merge(TASK, at.guard({ approval: approval.id, issuer: "captain" }));
    };
    const carried = () =>
      [...at.line(), ...(at.open()?.members ?? [])].map((change) => change.head);
    return { ...at, tried, merge, carried };
  }

  it("is neither tried nor put in line on an approval from recorded words, and joins on the click", async () => {
    const at = await asked();
    for (const states of [["pending"], ["success"]] as const) {
      at.forge.states = [...states];
      expect(await at.merge({ fromWords: true })).toMatchObject({
        ok: false,
        stop: "draft",
        text: expect.stringContaining("the person asked for drafts only"),
      });
    }
    expect(at.tried).not.toHaveBeenCalled();
    expect(at.carried()).toEqual([]);
    await at.merge();
    expect(at.carried()).toEqual([HEAD]);
  });

  it("still tells what its batch already merged", async () => {
    const at = await asked();
    vi.spyOn(at.batches, "standing").mockReturnValue({
      state: "merged",
      receipt: { number: 50, sha: HEAD, url: null, at: 1 },
    } as unknown as ReturnType<typeof at.batches.standing>);
    expect(await at.merge({ fromWords: true })).toMatchObject({ ok: true });
  });
});
