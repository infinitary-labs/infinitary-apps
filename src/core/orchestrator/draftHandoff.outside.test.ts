import type { CheckedOut } from "@shared/workCopies";
import { describe, expect, it } from "vitest";
import { FakeForge, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import type { ForgePull } from "../forge";
import { seedProject } from "../workspace/seedProject";
import { CHECK_WATCH_SLOW_MS, CHECK_WATCH_WHOLE_AFTER_MS } from "./checkWatch";

const id = "ab12cd34";
const origin = "https://github.com/x/y.git";
const branch = "fm/task-ab12cd34";
const head = "1".repeat(40);
const newer = "2".repeat(40);

class HostedDraft extends FakeForge {
  headRepo = "x/y";
  async pull(): Promise<ForgePull> {
    const change = this.change!;
    return {
      number: change.number!,
      state: "open",
      merged: false,
      headSha: change.headSha,
      branch: change.branch,
      base: "main",
      headRepo: this.headRepo,
      url: change.url!,
      readiness: change.draft ? "draft" : "clean",
    };
  }
}

/** A draft on the task's branch that the app neither opened nor published a story to. */
function fixture() {
  const forge = new HostedDraft();
  forge.change = {
    number: 23,
    url: "https://github.com/x/y/pull/23",
    headSha: head,
    branch,
    title: "fix: ship it",
    draft: true,
  };
  const copy: { at: CheckedOut | null; reads: number; onRead?: () => void } = {
    at: { branch, head, dirty: false },
    reads: 0,
  };
  const h = setup({
    forge,
    checkedOut: async () => {
      copy.reads += 1;
      copy.onRead?.();
      return copy.at;
    },
  });
  const repo = seedProject(h.db, {
    id: "meter",
    name: "meter",
    path: h.paths,
    origin,
    delivery: "direct-pr",
    autonomy: true,
  });
  insertTask(h.tasks, { repoId: repo.id, repoDir: repo.path, branch, deviceId: "other-computer" });
  return {
    ...h,
    forge,
    copy,
    delivery: () => h.tasks.get(id)!.delivery!,
    ready: () => forge.calls.filter((c) => c.startsWith("markReady ")),
    merges: () => forge.calls.filter((c) => c.startsWith("putIn ")),
  };
}

describe("a draft opened on the task's branch outside the app", () => {
  it("is sent for review once from its card, and sends no merge the host would refuse", async () => {
    const h = fixture();
    expect(await h.service.merges.merge(id)).toMatchObject({ ok: false, stop: "draft" });
    expect(h.merges()).toEqual([]);

    const { round, ...handoff } = h.delivery().draftHandoff!;
    expect(handoff).toMatchObject({ head, number: 23, draft: true });
    h.tasks.delivery.recordPermissionRecords(id, {
      completionOffers: [
        {
          cardId: "card",
          offerId: "offer",
          sendRound: round,
          prNumber: 23,
          headSha: head,
          at: 100,
          destination: { origin, repoId: "meter", branch },
        },
      ],
    });
    const press = () => h.service.sendDraftOnly(id, "card", "offer", round);
    await press();
    await press();
    expect(h.ready()).toEqual([`markReady ${head}`]);
    expect(h.delivery().draftHandoff?.attempt).toEqual({ offer: "offer", confirmed: true });
    expect(h.delivery().mergeAuthorization).toBeUndefined();
    expect(h.merges()).toEqual([]);
  });

  it("gets a new offer at a newer commit once the working copy holds it", async () => {
    const h = fixture();
    await h.service.checks.run(id);
    const { round } = h.delivery().draftHandoff!;
    h.forge.change!.headSha = newer;
    await h.service.checks.run(id);
    expect(h.delivery().draftHandoff).toMatchObject({ draft: false, head });
    h.copy.at = { branch, head: newer, dirty: false };
    await h.service.checks.run(id);
    expect(h.delivery().draftHandoff).toMatchObject({ draft: true, head: newer });
    expect(h.delivery().draftHandoff!.round).not.toBe(round);
  });

  it("is recognized with work left to commit beside the pushed commit", async () => {
    const h = fixture();
    h.copy.at = { branch, head, dirty: true };
    await h.service.checks.run(id);
    expect(h.delivery().draftHandoff?.draft).toBe(true);
  });

  type Fixture = ReturnType<typeof fixture>;
  it("replaces an open card's merge at a paced watch read once a ready request returns to draft", async () => {
    const h = fixture();
    h.forge.states = ["pending"];
    h.forge.change!.draft = false;
    await h.service.checks.run(id);
    h.tasks.delivery.recordPermissionRecords(id, {
      completionOffers: [
        {
          cardId: "card",
          offerId: "offer",
          prNumber: 23,
          headSha: head,
          at: 100,
          destination: { origin, repoId: "meter", branch },
        },
      ],
    });
    h.forge.change!.draft = true;
    const now = Date.now();
    const watch = { head, since: now, nextAt: now, tries: 0 };
    h.tasks.delivery.recordChangeEvidence(id, { ciWatch: watch });
    await h.service.checks.readWatched(id);
    expect(h.copy.reads).toBe(0);
    expect(h.delivery().draftHandoff).toBeUndefined();

    h.tasks.delivery.recordChangeEvidence(id, {
      ciAt: now - CHECK_WATCH_SLOW_MS,
      ciWatch: { ...watch, since: now - CHECK_WATCH_WHOLE_AFTER_MS },
    });
    await h.service.checks.readWatched(id);
    expect(h.delivery().draftHandoff).toMatchObject({
      draft: true,
      head,
      existingOffer: { cardId: "card", offerId: "offer" },
    });
    await h.service.sendDraftOnly(id, "card", "offer", h.delivery().draftHandoff!.round);
    expect(h.ready()).toEqual([`markReady ${head}`]);
    expect(h.merges()).toEqual([]);
  });

  it("is recognized by the read after a crew turn", async () => {
    const h = fixture();
    h.forge.states = ["pending"];
    const now = Date.now();
    h.tasks.delivery.recordChangeEvidence(id, {
      ciWatch: { head, since: now, nextAt: now, tries: 0 },
    });
    await h.service.checks.readWatched(id, true);
    expect(h.delivery().draftHandoff?.draft).toBe(true);
  });

  it("is recognized by the fast watch read that finds its checks finished", async () => {
    const h = fixture();
    h.forge.states = ["success"];
    const now = Date.now();
    h.tasks.delivery.recordChangeEvidence(id, {
      ciWatch: { head, since: now, nextAt: now, tries: 0 },
    });
    await h.service.checks.readWatched(id);
    expect(h.delivery().draftHandoff?.draft).toBe(true);
  });

  const reads = {
    "an explicit check": (h: Fixture) => h.service.checks.run(id),
    "a watch read": (h: Fixture) => h.service.checks.readWatched(id, true),
  };
  const published = (number: number, at: string) => ({
    prNumber: number,
    prUrl: `https://github.com/x/y/pull/${number}`,
    ownPublishedPull: {
      origin,
      branch,
      number,
      head: at,
      url: `https://github.com/x/y/pull/${number}`,
    },
  });
  it.each(
    Object.entries(reads).flatMap(([name, read]) => [
      { name, read, newer: "the branch's first selected request", ...published(24, newer) },
      { name, read, newer: "a newer commit of the same request", ...published(23, newer) },
    ]),
  )("$name leaves $newer as published meanwhile", async ({ read, name: _, newer: __, ...kept }) => {
    const h = fixture();
    h.copy.onRead = () => h.tasks.delivery.recordChangeEvidence(id, kept);
    await read(h);
    expect(h.copy.reads).toBe(1);
    expect(h.delivery()).toMatchObject(kept);
  });

  it.each<[string, (h: Fixture) => void]>([
    [
      "the working copy at another commit",
      (h) => (h.copy.at = { branch, head: newer, dirty: false }),
    ],
    [
      "another branch checked out",
      (h) => (h.copy.at = { branch: "someone/else", head, dirty: false }),
    ],
    ["a detached checkout", (h) => (h.copy.at = { branch: null, head, dirty: false })],
    ["a computer that cannot answer", (h) => (h.copy.at = null)],
    ["a fork's branch of the same name", (h) => (h.forge.headRepo = "contributor/y")],
    ["a request that is ready", (h) => (h.forge.change!.draft = false)],
    [
      "a draft the project's review rule opened",
      (h) =>
        h.tasks.delivery.recordChangeEvidence(id, { reviewDraft: { number: 23, draft: true } }),
    ],
    [
      "the task closed while its working copy was read",
      (h) =>
        (h.copy.onRead = () =>
          h.tasks.close(id, { status: "dropped", reason: "discarded", actor: "captain" })),
    ],
  ])("is not the task's to send with %s", async (_reason, arrange) => {
    const h = fixture();
    arrange(h);
    await h.service.checks.run(id);
    expect(h.delivery()?.draftHandoff).toBeUndefined();
    expect(h.delivery()?.ownPublishedPull).toBeUndefined();
    expect(h.ready()).toEqual([]);
  });
});
