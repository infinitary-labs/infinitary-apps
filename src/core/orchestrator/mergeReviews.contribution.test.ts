import { RISK_DIMENSIONS, type RiskDeclaration } from "@shared/risk";
import { describe, expect, it } from "vitest";
import { HEAD, onGitHub, openPull } from "../../../tests/helpers/mergeReviewsHarness";
import type { FakeForge } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgeApi, type ForgeChange, parseApiRequest } from "../forge";
import { stageChangePresentation } from "../pi/changePresentation";

/** The pull request the forge stand-in holds now, read past the narrowing of an earlier write. */
const currentChange = (forge: FakeForge): ForgeChange | null => forge.change;

// A task contributing upstream opens its pull request from the person's fork,
// so its head lives in another repository. Naming that pull request by its
// number made it a contributor review, whose story the host then refused to
// publish after the next push: "The contributor's source or version changed".
describe("a contribution's own pull request named by its number", () => {
  const FORK = { id: 912, fullName: "me/y", origin: "https://github.com/me/y.git" };
  const PUSHED = "9d3e5b7a1c2f4e6d8b0a9c7e5f3d1b2a4c6e8f01";
  const CONTRIBUTOR_WORDS = "This change comes from a contributor's fork.";

  async function contributing() {
    const at = await onGitHub();
    seedDelivery(at.tasks, at.task.id, {
      contribution: {
        upstream: { id: 77, fullName: "x/y", origin: "https://github.com/x/y.git" },
        fork: FORK,
        destination: "upstream",
      },
    });
    at.host.pull = openPull({ headRepo: FORK.fullName, headRepoId: FORK.id });
    return at;
  }

  it("keeps it as the task's own change, while another fork's same-named branch is a contributor's", async () => {
    const at = await contributing();
    const own = await at.service.checkTool.checkForCrew(at.task.id, { pull: 23 });
    expect(own).toContain("Merge review mr");
    expect(own).not.toContain(CONTRIBUTOR_WORDS);
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.task.id)?.delivery?.prNumber).toBe(23);

    at.host.pull = openPull({ headRepo: "someone/y", headRepoId: 5150 });
    const theirs = await at.service.checkTool.checkForCrew(at.task.id, { pull: 24 });
    expect(theirs).toContain(CONTRIBUTOR_WORDS);
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toMatchObject({
      number: 24,
      headRepo: "someone/y",
    });
  });

  it("publishes the story into its description after a push, from the selection saved before", async () => {
    const at = await contributing();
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
    at.forge.opened = { ...at.forge.opened, number: 23, headSha: HEAD };
    at.readHead.mockResolvedValue(HEAD);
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
    await publish(HEAD, "The example names the current command.");
    expect(at.forge.calls.filter((call) => call.startsWith("openChange"))).toHaveLength(1);
    const review = await at.prepare();
    // The selection a task saved when its own pull request was read as a contributor's.
    seedDelivery(at.tasks, at.task.id, { checkTarget: review });

    at.host.pull = { ...at.host.pull, headSha: PUSHED };
    const opened = currentChange(at.forge);
    if (!opened) throw new Error("The contribution's pull request did not open");
    at.forge.change = { ...opened, headSha: PUSHED };
    at.readHead.mockResolvedValue(PUSHED);
    pushed = PUSHED;
    expect(await at.service.checkTool.checkForCrew(at.task.id, { pull: 23 })).not.toContain(
      CONTRIBUTOR_WORDS,
    );
    expect(at.tasks.get(at.task.id)?.delivery?.checkTarget).toBeUndefined();
    expect(at.tasks.get(at.task.id)?.delivery?.prNumber).toBe(23);

    const republished = await publish(PUSHED, "The example names the pushed command.");
    expect(republished).not.toContain("source or version changed");
    expect(at.forge.calls).toContain("updateChangeBody #23");
    expect(at.forge.change?.body).toContain("The example names the pushed command");
    expect(at.forge.calls.filter((call) => call.startsWith("openChange"))).toHaveLength(1);
    expect(writes.filter((write) => !write.startsWith("GET"))).toEqual([]);
  });
});
