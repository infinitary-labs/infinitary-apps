import { describe, expect, it, vi } from "vitest";
import { atDispatch } from "../orchestrator/changeMerge";
import { type Forge, type ForgeChange, ForgeError, ForgeWriteError } from "./forge";
import { sendMerge } from "./sendMerge";

// Intent: a GitLab merge train is used only by a merge card's click, and that click's last
// approval check runs as the train add leaves, never a batch's merge (the offer: "Batches
// do not use trains").
const change = {
  number: 4,
  url: null,
  branch: "b",
  headSha: "a".repeat(40),
  title: "t",
} as ForgeChange;

function forgeOnTrain() {
  const putIn = vi.fn(async () => ({ queued: true as const }));
  const mergesOnTrain = vi.fn(async () => true);
  return { putIn, mergesOnTrain, place: "gitlab.com" } as unknown as Forge & {
    putIn: typeof putIn;
    mergesOnTrain: typeof mergesOnTrain;
  };
}

describe("sendMerge on a host with a merge train", () => {
  it("takes the train for a merge card's click and hands over the last check", async () => {
    const forge = forgeOnTrain();
    const hook = () => {};
    const prepare = vi.fn(() => hook);
    expect(await sendMerge(forge, change, change.headSha, "squash", { prepare })).toEqual({
      kind: "queued",
    });
    expect(prepare).toHaveBeenCalledWith(expect.any(Function), true);
    expect(forge.putIn).toHaveBeenCalledWith(change, change.headSha, "squash", hook, true);
  });

  // Intent: a maintainer's review - a version the train would refuse, such as a head with no
  // pipeline, merges directly where the project does not enforce its train.
  it("merges directly a version the train does not take, asking about that exact version", async () => {
    const forge = forgeOnTrain();
    forge.mergesOnTrain.mockResolvedValue(false);
    forge.putIn.mockResolvedValue({ sha: "c".repeat(40) } as never);
    const hook = () => {};
    const prepare = vi.fn(() => hook);
    expect(await sendMerge(forge, change, change.headSha, "squash", { prepare })).toEqual({
      kind: "merged",
      answer: { sha: "c".repeat(40) },
    });
    expect(forge.mergesOnTrain).toHaveBeenCalledWith({
      number: change.number,
      headSha: change.headSha,
    });
    expect(prepare).toHaveBeenCalledWith(expect.any(Function), false);
    expect(forge.putIn).toHaveBeenCalledWith(change, change.headSha, "squash", hook);
  });

  it("holds the click, sending nothing, where the version's pipeline cannot be read", async () => {
    const forge = forgeOnTrain();
    forge.mergesOnTrain.mockRejectedValue(new ForgeError("transient", "no answer"));
    expect(
      await sendMerge(forge, change, change.headSha, "squash", { prepare: () => () => {} }),
    ).toMatchObject({ kind: "refused", sent: false });
    expect(forge.putIn).not.toHaveBeenCalled();
  });

  // Intent: INA-3's review: a refusal GitLab gives a train add for good (409 for a request the train
  // took meanwhile, 400, 403) says nothing was added, so the send counts as not sent and a merge
  // found later is another actor's; a direct merge's refusal keeps the send it made.
  it.each([
    [true, "failed", false],
    [true, "uncertain", true],
    [false, "failed", true],
  ] as const)(
    "reads a send's refusal (train %s, outcome %s) as sent: %s",
    async (train, outcome, sent) => {
      const forge = forgeOnTrain();
      forge.mergesOnTrain.mockResolvedValue(train);
      forge.putIn.mockImplementation(async (...args: unknown[]) => {
        (args[3] as (() => void) | undefined)?.();
        throw new ForgeWriteError(outcome, "refused", "GitLab answered 409");
      });
      const answer = await sendMerge(forge, change, change.headSha, "squash", {
        prepare: (onSent) => () => onSent(),
      });
      expect(answer.kind === "refused" ? answer.sent : answer.kind).toBe(
        outcome === "uncertain" ? "unconfirmed" : sent,
      );
    },
  );

  it("merges a batch directly and never asks about or reads trains", async () => {
    const forge = forgeOnTrain();
    await sendMerge(forge, change, change.headSha, "merge");
    expect(forge.mergesOnTrain).not.toHaveBeenCalled();
    expect(forge.putIn).toHaveBeenCalledWith(change, change.headSha, "merge");
  });
});

describe("atDispatch for a train add", () => {
  const gitlab = { place: "gitlab.com" } as Forge;
  it("runs the check only when the add leaves", () => {
    const check = vi.fn(() => undefined);
    const sent = vi.fn();
    const leaving = atDispatch(gitlab, undefined, check, sent, true);
    expect(check).not.toHaveBeenCalled();
    leaving?.();
    expect(check).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
  });

  it("runs it at once for a direct merge", () => {
    const check = vi.fn(() => undefined);
    expect(atDispatch(gitlab, undefined, check, vi.fn())).toBeUndefined();
    expect(check).toHaveBeenCalledOnce();
  });
});
