/**
 * A kept approval whose merge the host's merge train already held, run through the real settle,
 * kept-approval and change records (tests/helpers/crewHarness.ts, crewHarnessGit.ts).
 */

import { saidPart } from "@shared/i18n/said";
import { describe, expect, it, vi } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { APPROVED, approved } from "../../../tests/helpers/crewHarnessGit";
import { ForgeWriteError } from "../forge";
import { captainMergeCommits } from "../projectFiles/captainMerges";
import { ChangeStore } from "../storage/changeStore";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeCrewTimersEachTest();

// Intent: INA-3's review of the GitLab merge train offer, on a GitLab-shaped stand-in (a merge train's
// car read by `inMergeTrain`, no host queue): a request the train already held when the app read it
// was never handed over by the app, so the approval follows its place but keeps no handoff, its later
// merge is recorded as found and waits for Apply, and a removal is never sent again unasked
// (docs/project-files.md, "Which text runs"; docs/forge.md, "The host's merge queue"). A train add
// GitLab refuses for good, beside a merge another actor then made, is that actor's too. A real add to
// the train beside them keeps its handoff and counts.
describe("a kept approval whose merge train already held the request", () => {
  async function clickMerge(heldBeforeClick: boolean) {
    const h = await approved({ kind: "gitlab" });
    h.forge.readsMergeTrain();
    h.forge.hostQueue = true;
    h.forge.onTrain = true;
    h.forge.heldBeforeClick = heldBeforeClick;
    h.forge.inQueue = heldBeforeClick;
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() =>
      expect(h.authorization()).toMatchObject({ waiting: { on: "host-queue", head: APPROVED } }),
    );
    h.crewmate.finishPrompt();
    await tick();
    return h;
  }

  type Harness = Awaited<ReturnType<typeof approved>>;

  /** The merge the host made, read by the approval as a later kept run does; what it recorded. */
  async function merged(h: Harness) {
    h.forge.queueMerges();
    await h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
    await vi.waitFor(() => expect(h.supervisor.settling.locks.holder(h.taskId)).toBeUndefined());
    return new ChangeStore(h.db).list().filter((one) => one.taskId === h.taskId);
  }

  const counted = (h: Harness, changes: Awaited<ReturnType<typeof merged>>) =>
    captainMergeCommits(changes, h.tasks.get(h.taskId)?.repoId ?? "");

  it("keeps the entry as observed, sends nothing, and leaves its later merge to wait for Apply", async () => {
    const h = await clickMerge(true);
    expect(h.forge.sends).toBe(0);
    expect(h.authorization()?.handed).toMatchObject({ head: APPROVED, observed: true });
    const changes = await merged(h);
    // Found, not the app's: the receipt is written, and it is no approved merge.
    expect(changes.map((one) => one.receipt)).toEqual([
      expect.objectContaining({ outcome: "merged", sha: `squash-${APPROVED}` }),
    ]);
    expect(changes[0]?.receipt?.approved).not.toBe(true);
    expect(counted(h, changes)).toEqual([]);
    await h.supervisor.disposeAll();
  });

  it("keeps a train add GitLab refused for good from crediting a merge another actor made", async () => {
    const h = await approved({ kind: "gitlab" });
    h.forge.readsMergeTrain();
    h.forge.onTrain = true;
    // The car appeared between the last read and the add: GitLab refuses it for good.
    h.forge.refuse = new ForgeWriteError("failed", "refused", "GitLab answered 409 to the add");
    h.supervisor.cardActions.act(h.card.id, "merge");
    await vi.waitFor(() => expect(h.forge.sends).toBe(1));
    h.crewmate.finishPrompt();
    await tick();
    h.forge.refuse = undefined;
    const changes = await merged(h);
    expect(changes.map((one) => one.receipt)).toEqual([
      expect.objectContaining({ outcome: "merged", sha: `squash-${APPROVED}` }),
    ]);
    expect(counted(h, changes)).toEqual([]);
    expect(h.forge.sends).toBe(1);
    await h.supervisor.disposeAll();
  });

  // Intent: the same refusal while the approval ends in flight (an interruption withdraws it after the
  // dispatch recorded its token): the token is settled wherever it now sits, a read-back does not take
  // it before GitLab's answer, and the merge another actor made is found, never credited.
  it.each([
    ["replaced by a second click", true],
    ["withdrawn with none after it", false],
  ])(
    "settles the refused attempt of an approval that ended while the add was in flight, %s",
    async (_name, replaced) => {
      const h = await approved({ kind: "gitlab" });
      h.forge.readsMergeTrain();
      h.forge.onTrain = true;
      h.forge.refuse = new ForgeWriteError("failed", "refused", "GitLab answered 409 to the add");
      const kept = () => h.tasks.get(h.taskId)?.delivery?.mergeAuthorization;
      let tokenWhileInFlight: string | undefined;
      let replacement: string | undefined;
      h.forge.afterDispatch = async () => {
        h.supervisor.settling.approvals.revokeMergeAuthorization(
          h.taskId,
          saidPart("recordNoteMergeWhyCaptainInterrupted"),
        );
        // The captain's second click mints a replacement approval of the same request, which carries
        // the unsettled token on (`carryUnsettled`); only then does the other actor's merge land.
        if (replaced)
          replacement = h.supervisor.settling.approvals.authorizeMerge(
            h.taskId,
            {
              cardId: h.card.id,
              ...(h.card.lifecycleId ? { lifecycleId: h.card.lifecycleId } : {}),
              ...(h.card.offerId ? { offerId: h.card.offerId } : {}),
              actionId: "merge",
            },
            false,
          );
        h.forge.merged = true;
        await h.supervisor.settling.kept.reconcileUnsettledSends(Date.now());
        tokenWhileInFlight = kept()?.attempt?.token;
      };
      h.supervisor.cardActions.act(h.card.id, "merge");
      await vi.waitFor(() => expect(h.forge.sends).toBe(1));
      await vi.waitFor(() => expect(kept()?.attempt, JSON.stringify(kept())).toBeUndefined());
      // The read-back left the in-flight attempt to GitLab's answer, which then settled it.
      if (replaced) expect(replacement).toBe("standing");
      expect(tokenWhileInFlight).toEqual(expect.any(String));
      expect(kept()?.unsettled ?? []).toEqual([]);
      h.crewmate.finishPrompt();
      await tick();
      // The ordinary read of a merge the host made, once the settle released the token: the same-head
      // merge is written as found (so a passing zero credit is no missing receipt) and is no approved one.
      h.forge.refuse = undefined;
      const changes = await merged(h);
      if (replaced) {
        expect(changes.map((one) => one.receipt)).toEqual([
          expect.objectContaining({ outcome: "merged", sha: `squash-${APPROVED}` }),
        ]);
        expect(changes[0]?.receipt?.approved).not.toBe(true);
      }
      expect(counted(h, changes)).toEqual([]);
      expect(h.forge.sends).toBe(1);
      await h.supervisor.disposeAll();
    },
  );

  it("keeps a real add to the train as a handoff, whose later merge counts", async () => {
    const h = await clickMerge(false);
    expect(h.forge.sends).toBe(1);
    expect(h.authorization()?.handed?.head).toBe(APPROVED);
    expect(h.authorization()?.handed).not.toHaveProperty("observed");
    expect(counted(h, await merged(h))).toEqual([{ sha: `squash-${APPROVED}` }]);
    await h.supervisor.disposeAll();
  });

  it("reads the observed entry's removal and sends nothing again", async () => {
    const h = await clickMerge(true);
    h.forge.inQueue = false;
    await h.supervisor.settling.kept.runMergeAuthorization(h.taskId);
    await vi.waitFor(() => expect(h.authorization()?.waiting?.on).toBe("host-removed"));
    expect(h.forge.queueReads).toBeGreaterThan(0);
    expect(h.forge.sends).toBe(0);
    expect(h.authorization()?.handed).toMatchObject({ head: APPROVED, observed: true });
    await h.supervisor.disposeAll();
  });
});
