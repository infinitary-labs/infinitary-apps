import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it } from "vitest";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { HEAD, onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import type { FakeForge } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import {
  CONTRIBUTION_DELIVERY_WORDS,
  type ForgeApi,
  type ForgeChange,
  NO_MISTAKES_ATTESTATION_PREFIX,
  parseApiRequest,
} from "../forge";
import { stageChangePresentation } from "../pi/changePresentation";
import { taskPullRequestsOf } from "../storage/changeProjection";
import { TaskStore } from "../storage/taskRecords";

/** The pull request the forge stand-in holds now, read past the narrowing of an earlier write. */
const currentChange = (forge: FakeForge): ForgeChange | null => forge.change;

/** The versions each review record in the pull request's description names. */
const recordedHeads = (forge: FakeForge): unknown[] =>
  (currentChange(forge)?.body ?? "")
    .split(NO_MISTAKES_ATTESTATION_PREFIX)
    .slice(1)
    .map((part) => JSON.parse(part.slice(0, part.indexOf(" -->"))).head_sha);

// A task contributing upstream opens its pull request from the person's fork,
// so its head lives in another repository. Naming that pull request by its
// number made it a contributor review, whose story the host then refused to
// publish after the next push: "The contributor's source or version changed".
describe("a contribution's own pull request named by its number", () => {
  const FORK = { id: 912, fullName: "me/y", origin: "https://github.com/me/y.git" };
  const PUSHED = "9d3e5b7a1c2f4e6d8b0a9c7e5f3d1b2a4c6e8f01";
  const CONTRIBUTOR_WORDS = "This change comes from a contributor's fork.";

  /** A task contributing to x/y from the fork me/y, whose story opened pull request #23. */
  async function opened() {
    const at = await onGitHub();
    seedDelivery(at.tasks, at.task.id, {
      contribution: {
        upstream: { id: 77, fullName: "x/y", origin: "https://github.com/x/y.git" },
        fork: FORK,
        destination: "upstream",
      },
    });
    at.host.pull = openPull({ headRepo: FORK.fullName, headRepoId: FORK.id });
    const writes: string[] = [];
    Object.assign(at.forge, {
      api: {
        place: "GitHub",
        defaultPerPage: 100,
        route: (method: string, path: string) =>
          parseApiRequest(method, path, { owner: "x", name: "y" }),
        nextPath: () => null,
        call: async (method: string, path: string) => {
          writes.push(`${method} ${path}`);
          return {
            status: 200,
            requestId: null,
            rateLimit: null,
            retryAfterSeconds: null,
            link: null,
            body: "[]",
          };
        },
      } satisfies ForgeApi,
      attachments: {
        destination: async () => ({
          host: "github.com",
          projectId: 77,
          fullName: "x/y",
          visibility: "public",
        }),
        upload: async () => {
          throw new Error("The text-only story has no media to upload.");
        },
      },
    });
    let pushed = HEAD;
    const openChange = at.forge.openChange.bind(at.forge);
    Object.assign(at.forge, {
      branchHead: async () => pushed,
      // Like the host, the opened pull request keeps the title and description it was opened with.
      openChange: async (input: Parameters<FakeForge["openChange"]>[0]) => {
        at.forge.change = { ...(await openChange(input)), title: input.title, body: input.body };
        return at.forge.change;
      },
    });
    const publish = async (head: string, whatChanged: string) => {
      const staged = await stageChangePresentation(
        {
          title: "fix: keep the example current",
          base: "1c0ffee51a2b3c4d5e6f708192a3b4c5d6e7f809",
          head,
          publishable: true,
          why: ["The example fell behind."],
          whatChanged: [whatChanged],
          before: ["The example named a removed command."],
          after: ["The example names the current command."],
          views: [],
          noPicture: "This change edits documentation text only.",
          checked: [{ check: "Docs build", result: "The docs built at this version." }],
          verification: [],
          risk: Object.fromEntries(
            RISK_DIMENSIONS.map((dimension) => [
              dimension,
              { level: "low", why: "Only documentation text changes." },
            ]),
          ) as RiskDeclaration,
          requiredActions: [],
          unfinished: [],
        },
        { taskId: at.task.id, worktree: at.paths, dir: at.paths },
      );
      const prepared = await at.service.publication.preparePresentation(at.task.id, staged);
      const revision = at.tasks.delivery.changePresentation(at.task.id)?.revisions.at(-1)?.revision;
      if (revision === undefined) throw new Error(`The story was not prepared: ${prepared}`);
      return at.service.publication.open(at.task.id, {
        title: "fix: keep the example current",
        presentation: revision,
      });
    };
    at.forge.change = null;
    at.forge.opened = {
      ...at.forge.opened,
      number: 23,
      url: "https://github.com/x/y/pull/23",
      headSha: HEAD,
    };
    at.readHead.mockResolvedValue(HEAD);
    await publish(HEAD, "The example names the current command.");
    const push = () => {
      at.host.pull = { ...at.host.pull, headSha: PUSHED };
      const open = currentChange(at.forge);
      if (!open) throw new Error("The contribution's pull request did not open");
      at.forge.change = { ...open, headSha: PUSHED };
      at.readHead.mockResolvedValue(PUSHED);
      pushed = PUSHED;
    };
    return { ...at, writes, publish, push };
  }

  it("keeps it as the task's own change, while another request from the fork's branch or another fork's is a contributor's", async () => {
    const at = await opened();
    const own = await at.service.checkTool.checkForCrew(at.task.id, { pull: 23 });
    expect(own).toContain(CONTRIBUTION_DELIVERY_WORDS);
    expect(own).not.toContain(CONTRIBUTOR_WORDS);
    expect(own).not.toContain("Your merge card merges it");
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.task.id)?.delivery?.prNumber).toBe(23);

    at.host.pull = openPull({ headRepo: FORK.fullName, headRepoId: FORK.id, base: "release" });
    expect(await at.service.checkTool.checkForCrew(at.task.id, { pull: 24 })).toContain(
      CONTRIBUTOR_WORDS,
    );
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toMatchObject({
      number: 24,
      base: "release",
    });
    at.host.pull = openPull({ headRepo: "someone/y", headRepoId: 5150 });
    expect(await at.service.checkTool.checkForCrew(at.task.id, { pull: 25 })).toContain(
      CONTRIBUTOR_WORDS,
    );
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toMatchObject({
      number: 25,
      headRepo: "someone/y",
    });
    expect(at.tasks.changeFor(at.task.id)?.handle?.number).toBe(23);
    const changes = at.tasks.changesFor(at.task.id);
    expect(changes.map((change) => change.handle?.number)).toEqual([23, 24, 25]);

    const [ownChange, sibling] = changes;
    await at.service.checkTool.checkForCrew(at.task.id, { change: sibling?.id });
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget?.number).toBe(24);
    expect(at.tasks.changeFor(at.task.id)?.handle?.number).toBe(23);
    await at.service.checkTool.checkForCrew(at.task.id, { change: ownChange?.id });
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.task.id)?.delivery?.prNumber).toBe(23);

    // Once the capped list no longer keeps #24's review, its change is read again from the host.
    seedDelivery(at.tasks, at.task.id, {
      mergeReviews: at.reviews().filter((review) => review.number !== 24),
    });
    at.host.pull = openPull({ headRepo: FORK.fullName, headRepoId: FORK.id, base: "release" });
    expect(await at.service.checkTool.checkForCrew(at.task.id, { change: sibling?.id })).toContain(
      CONTRIBUTOR_WORDS,
    );
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget?.number).toBe(24);
    expect(at.tasks.changeFor(at.task.id)?.handle?.number).toBe(23);
  });

  it("replaces the story and its review record in the description after a push, from what an earlier app saved", async () => {
    const at = await opened();
    // Its reviewed version's record is in the description, as the project's checks read it.
    at.forge.checksReadRecord = async () => true;
    const reviewed = (head: string) =>
      seedDelivery(at.tasks, at.task.id, {
        reviewVerdict: "pass",
        reviewSha: head,
        liveValidation: noSurfaceProof(head),
      });
    reviewed(HEAD);
    await at.publish(HEAD, "The example names the current command.");
    expect(recordedHeads(at.forge)).toEqual([HEAD]);
    const changesOf23 = () =>
      at.tasks.changesFor(at.task.id).filter((change) => change.handle?.number === 23);
    // The selection an earlier app saved when it read the task's own pull
    // request as a contributor's, as it read every fork's; a push is read there.
    seedDelivery(at.tasks, at.task.id, { checkTarget: await at.prepare() });
    at.push();
    at.forge.atHead[PUSHED] = [{ name: "linux-checks", state: "pending" }];
    await at.service.checkTool.checkForCrew(at.task.id);
    expect((await at.service.mergeCard.walk(at.task.id)).stop?.missing).toContain(
      CONTRIBUTION_DELIVERY_WORDS,
    );
    // Its record also kept a second change for that pull request: the earlier
    // app's reading is this one's for a task with no contribution route.
    const saved = at.tasks.get(at.task.id);
    if (!saved?.delivery) throw new Error("The task has no delivery");
    new TaskStore(at.db).changes.project({
      ...saved,
      delivery: { ...saved.delivery, contribution: undefined },
    });
    expect(changesOf23()[1]?.versions.map((version) => version.head)).toContain(PUSHED);

    at.forge.atHead[PUSHED] = [{ name: "linux-checks", state: "success" }];
    expect(await at.service.checkTool.checkForCrew(at.task.id, { pull: 23 })).not.toContain(
      CONTRIBUTOR_WORDS,
    );
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.task.id)?.delivery?.prNumber).toBe(23);
    const [change, ...more] = changesOf23();
    expect(more).toEqual([]);
    expect(change?.versions.map((version) => version.head)).toEqual([HEAD, PUSHED]);
    expect(taskPullRequestsOf(at.tasks.changesFor(at.task.id), undefined)).toEqual([
      { number: 23, url: "https://github.com/x/y/pull/23", ci: "green" },
    ]);

    reviewed(PUSHED);
    const republished = await at.publish(PUSHED, "The example names the pushed command.");
    expect(republished).not.toContain("source or version changed");
    expect(at.forge.calls).toContain("updateChangeBody #23");
    expect(currentChange(at.forge)?.body).toContain("The example names the pushed command");
    expect(recordedHeads(at.forge)).toEqual([PUSHED]);
    expect(at.forge.calls.filter((call) => call.startsWith("openChange"))).toHaveLength(1);
    expect(at.writes.filter((write) => !write.startsWith("GET"))).toEqual([]);
  });
});
