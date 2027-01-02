import { changePageUrl } from "@shared/forgeKinds";
import type { CheckedOut } from "@shared/workCopies";
import { describe, expect, it } from "vitest";
import { FakeForge, insertTask, setup } from "../../../tests/helpers/prCiHarness";
import type { Forge, ForgePull } from "../forge";
import { seedProject } from "../workspace/seedProject";
import {
  CHECK_WATCH_BOUND_MS,
  CHECK_WATCH_SLOW_MS,
  CHECK_WATCH_WHOLE_AFTER_MS,
  CheckWatcher,
} from "./checkWatch";
import type { TypedWake } from "./wakes";

const id = "ab12cd34";
const githubOrigin = "https://github.com/x/y.git";
const branch = "fm/task-ab12cd34";
const head = "1".repeat(40);
const newer = "2".repeat(40);

class HostedDraft extends FakeForge {
  headRepo = "x/y";
  author = { id: "7", handle: "bob" };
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
      author: this.author,
      readiness: change.draft ? "draft" : "clean",
    };
  }
}

/** A draft on the task's branch that the app neither opened nor published a story to. */
function fixture(kind: Forge["kind"] = "github", origin = githubOrigin) {
  const forge = new HostedDraft({ kind });
  const url = changePageUrl(kind, new URL(origin).host, "x/y", 23);
  forge.change = {
    number: 23,
    url,
    headSha: head,
    branch,
    title: "fix: ship it",
    draft: true,
  };
  const copy: { at: CheckedOut | null; reads: number; onRead?: () => void | Promise<void> } = {
    at: { branch, head, dirty: false },
    reads: 0,
  };
  const h = setup({
    forge,
    checkedOut: async () => {
      copy.reads += 1;
      const answer = copy.at;
      await copy.onRead?.();
      return answer;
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
  /** A card's offer of the draft as the last check reading left it, and its press. */
  async function offered(h: ReturnType<typeof fixture>, origin = githubOrigin) {
    await h.service.checks.run(id);
    const { round } = h.delivery().draftHandoff!;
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
    return () => h.service.sendDraftOnly(id, "card", "offer", round);
  }

  it.each<[Forge["kind"], string]>([
    ["github", githubOrigin],
    ["gitlab", "https://gitlab.com/x/y.git"],
    ["bitbucket", "https://bitbucket.org/x/y.git"],
  ])(
    "on %s is sent for review once from its card, and sends no merge the host would refuse",
    async (kind, origin) => {
      const h = fixture(kind, origin);
      expect(await h.service.merges.merge(id)).toMatchObject({ ok: false, stop: "draft" });
      expect(h.merges()).toEqual([]);

      const press = await offered(h, origin);
      expect(h.delivery().draftHandoff).toMatchObject({
        head,
        number: 23,
        draft: true,
        author: { id: "7", handle: "bob" },
      });
      await press();
      await press();
      expect(h.ready()).toEqual([`markReady ${head}`]);
      expect(h.delivery().draftHandoff?.attempt).toEqual({ offer: "offer", confirmed: true });
      expect(h.delivery().mergeAuthorization).toBeUndefined();
      expect(h.merges()).toEqual([]);
    },
  );

  it.each<[string, (h: ReturnType<typeof fixture>) => void | Promise<unknown>]>([
    [
      "a push",
      (h) => {
        h.forge.change!.headSha = newer;
      },
    ],
    [
      "its return to draft",
      async (h) => {
        h.forge.change!.draft = false;
        await h.service.checks.run(id);
        h.forge.change!.draft = true;
        await h.service.checks.run(id);
      },
    ],
  ])("sends nothing from a card shown before %s", async (_event, happen) => {
    const h = fixture();
    const press = await offered(h);
    await happen(h);
    await press();
    expect(h.ready()).toEqual([]);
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
          destination: { origin: githubOrigin, repoId: "meter", branch },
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
    "an explicit check": {
      read: (h: Fixture) => h.service.checks.run(id),
      overtaken: (again: boolean) => ({ transient: again }),
    },
    "a watch read": {
      read: (h: Fixture) => h.service.checks.readWatched(id, true),
      overtaken: () => ({ kind: "superseded" }),
    },
  };
  const races = [
    { newer: "the branch's first selected request", number: 24, copyAt: head, again: false },
    { newer: "a newer commit of the same request", number: 23, copyAt: head, again: true },
    { newer: "a newer commit already checked out", number: 23, copyAt: newer, again: true },
  ];
  it.each(
    Object.entries(reads).flatMap(([name, { read, overtaken }]) =>
      races.map((race) => ({ name, read, overtaken, ...race })),
    ),
  )(
    "$name leaves $newer as another check recorded it",
    async ({ read, overtaken, number, copyAt, again }) => {
      const h = fixture();
      h.copy.at = { branch, head: copyAt, dirty: false };
      let recorded: unknown;
      h.copy.onRead = async () => {
        h.copy.onRead = undefined;
        h.copy.at = { branch, head: newer, dirty: false };
        const url = `https://github.com/x/y/pull/${number}`;
        h.forge.change = { ...h.forge.change!, number, url, headSha: newer };
        await h.service.checks.run(id);
        recorded = h.delivery();
      };
      expect(await read(h)).toMatchObject(overtaken(again));
      expect(recorded).toMatchObject({
        prNumber: number,
        headSha: newer,
        checks: { headSha: newer },
        draftHandoff: { number, head: newer, draft: true },
        ownPublishedPull: { number, head: newer },
      });
      expect(h.delivery()).toEqual(recorded);
    },
  );

  it.each([
    { during: "its checks read", copyAt: head },
    { during: "its checkout read", copyAt: head },
    { during: "its checkout read, already at that commit", copyAt: newer },
  ])(
    "keeps a watch at its time limit when a newer commit finishes during $during",
    async ({ during, copyAt }) => {
      const h = fixture();
      h.copy.at = { branch, head: copyAt, dirty: false };
      const now = Date.now();
      const watch = { head, since: now - CHECK_WATCH_BOUND_MS - 1, nextAt: now, tries: 0 };
      h.tasks.delivery.recordChangeEvidence(id, { ciWatch: watch });
      let overtook = 0;
      const overtake = async () => {
        if (overtook++) return;
        h.copy.at = { branch, head: newer, dirty: false };
        h.forge.change = { ...h.forge.change!, headSha: newer };
        await h.service.checks.readForOffer(id);
      };
      if (during === "its checks read") {
        const checks = h.forge.checks.bind(h.forge);
        h.forge.checks = async (...asked) => {
          const answer = await checks(...asked);
          await overtake();
          return answer;
        };
      } else h.copy.onRead = overtake;
      const wakes: TypedWake[] = [];
      const watcher = new CheckWatcher({
        tasks: h.tasks,
        inbox: { woken: () => false },
        read: (taskId, afterTurn) => h.service.checks.readWatched(taskId, afterTurn),
        steer: async (_taskId, wake) => {
          wakes.push(wake);
        },
      });

      await watcher.poll(now);
      expect(overtook).toBeGreaterThan(0);
      expect(wakes).toEqual([]);
      expect(h.delivery()).toMatchObject({
        headSha: newer,
        checks: { headSha: newer },
        ciWatch: { head, since: watch.since, tries: 1 },
      });

      await watcher.poll(h.delivery().ciWatch!.nextAt);
      expect(wakes).toMatchObject([{ facts: { outcome: "finished", head: newer } }]);
      expect(h.delivery().ciWatch).toBeUndefined();
    },
  );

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
      "a contribution to another project",
      (h) => {
        h.tasks.delivery.recordChangeEvidence(id, {
          contribution: {
            upstream: { id: 1, fullName: "x/y", origin: githubOrigin },
            fork: { id: 2, fullName: "bob/y", origin: "https://github.com/bob/y.git" },
            destination: "upstream",
          },
        });
      },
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
