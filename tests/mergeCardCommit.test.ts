import { WORK_TOOL_REQUESTS } from "@shared/workTools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubForge } from "../src/core/forge/providers/github/githubForge";
import { PlacedTasks } from "../src/core/helper/placedTasks";
import { type TaskAsks, toolCallbacks } from "../src/core/helper/toolCallbacks";
import type { MergeGuard } from "../src/core/orchestrator/mergeOutcome";
import { type GitHubStub, startGitHubStub } from "./e2e/githubStub";
import { type FakeForge, insertDirectPrTask, setup } from "./helpers/prCiHarness";
import { scratchDir } from "./helpers/scratchDirs";

vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INFI-2's release handoff requires a merge commit at the checked batch head, not a
// squash, rebase, a host queue's choice, or a merge past the branch's rules.
const HEAD = "789a83463d0e5613995a2481c240243b5ae24e97";
const LATER = "43c8902ec41fcd98ee5ecabc0737c8bec0e660ef";
const REPO = "/repos/octo/meterlab";
const PULL = 151;
const PR = `${REPO}/pulls/${PULL}`;
const BRANCH = "release/batch-12";
const TITLE = "Release batch 12";
const taskId = "ab12cd34";

describe("the merge card for a repository-managed release batch", () => {
  let github: GitHubStub | undefined;
  afterEach(async () => {
    await github?.close();
    github = undefined;
  });

  async function onBatch() {
    const stub = await startGitHubStub();
    github = stub;
    const setHead = (headSha: string) =>
      stub.serveNumbered({ number: PULL, branch: BRANCH, title: TITLE, headSha });
    setHead(HEAD);
    const sent: { path: string; body: unknown }[] = [];
    let unavailable:
      | "settings"
      | "rules"
      | "malformed-rules"
      | "raced-queue"
      | "raced-head"
      | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const { pathname: path } = new URL(String(input instanceof Request ? input.url : input));
      if (init?.method && init.method !== "GET")
        sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (init?.method === "PUT" && /\/merge(?:-async)?$/.test(path)) {
        if (unavailable === "raced-head") setHead(LATER);
        if (unavailable === "raced-queue")
          return Response.json(
            { message: "Pull request must be added to the merge queue" },
            { status: 405 },
          );
      }
      if (unavailable === "settings" && path === REPO)
        return Response.json({ default_branch: "main" });
      if (path === `${REPO}/rules/branches/main`) {
        if (unavailable === "rules")
          return Response.json({ message: "Resource not accessible" }, { status: 403 });
        if (unavailable === "malformed-rules") return Response.json([{}]);
      }
      return fetch(input, init);
    };
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "octo", name: "meterlab", dir: "/r" },
      { token: async () => "gho_e2e_sign_in", apiBaseUrl: stub.url, fetch: fetcher },
    );
    const { service, tasks, repos } = setup({ forgeFor: () => forge as unknown as FakeForge });
    await insertDirectPrTask(tasks, repos);
    const task = tasks.get(taskId);
    if (!task?.repoId) throw new Error("the task was not seeded");
    repos.configure(task.repoId, { origin: "https://github.com/octo/meterlab.git" });
    const check = (head = HEAD) => {
      const input = { pull: PULL, mergeCommit: head };
      return service.checkTool.checkForCrew(taskId, input);
    };
    const selected = () => {
      const review = tasks.get(taskId)?.delivery?.checkTarget;
      if (!review) throw new Error("the existing batch was not selected");
      return review.id;
    };
    const click = (guard?: MergeGuard) => service.reviews.mergeReview(taskId, selected(), guard);
    return {
      check,
      click,
      selected,
      sent,
      stub,
      service,
      setHead,
      setUnavailable: (what: typeof unavailable) => (unavailable = what),
    };
  }

  it("sends the merge commit at the checked head, even when a squash and rebase are available", async ({
    annotate,
  }) => {
    const batch = await onBatch();
    expect(await batch.check()).toContain("Offer only a merge commit at this checked head");
    await batch.service.checkTool.checkForCrew(taskId, { pull: PULL });
    expect(batch.sent).toEqual([]);
    expect(await batch.service.reviews.reviewGate(taskId, batch.selected())).toBeUndefined();
    expect(
      (
        await batch.click({
          head: HEAD,
          prNumber: PULL,
          unattended: false,
          beforeDispatch: () => undefined,
        })
      ).ok,
    ).toBe(true);
    expect(batch.sent).toEqual([
      {
        path: `${PR}/merge`,
        body: { sha: HEAD, merge_method: "merge", commit_title: TITLE, commit_message: "" },
      },
    ]);
    expect(batch.stub.merges()).toMatchObject([{ number: PULL, sha: HEAD, method: "merge" }]);
    await annotate(`Outbound GitHub requests: ${JSON.stringify(batch.sent)}`);
  });

  it.each(["", HEAD.slice(0, 12), LATER])(
    "refuses to select a batch at an unchecked head (%s)",
    async (head) => {
      const batch = await onBatch();
      expect(await batch.check(head)).toMatch(/Merge review refused:.*(?:full|checked) head/);
      expect(batch.sent).toEqual([]);
    },
  );

  it.each(["", LATER])("refuses a head missing or moved after selection (%s)", async (head) => {
    const batch = await onBatch();
    await batch.check();
    batch.setHead(head);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it.each(["settings", "rules", "malformed-rules"] as const)(
    "sends nothing when GitHub does not report the %s",
    async (what) => {
      const batch = await onBatch();
      await batch.check();
      batch.setUnavailable(what);
      expect((await batch.click()).ok).toBe(false);
      expect(batch.sent).toEqual([]);
    },
  );

  it("does not settle for squash or rebase when the merge button is turned off", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setMergeButtons({ merge: false, squash: true, rebase: true });
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it("does not send when the base rule requires linear history", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setRulesets([
      {
        id: 12,
        name: "Linear history",
        bypass: "never",
        rules: [{ type: "required_linear_history" }],
      },
    ]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it("does not enter a host queue, even when its method is merge", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setRulesets([
      {
        id: 12,
        name: "Release queue",
        bypass: "never",
        rules: [{ type: "merge_queue", parameters: { merge_method: "MERGE" } }],
      },
    ]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it.for(["raced-queue", "raced-head"] as const)(
    "sends no alternate request on a late refusal (%s)",
    async (what, { annotate }) => {
      const batch = await onBatch();
      await batch.check();
      batch.setUnavailable(what);
      const outcome = await batch.click();
      expect(outcome.ok).toBe(false);
      expect(batch.sent).toEqual([
        {
          path: `${PR}/merge`,
          body: { sha: HEAD, merge_method: "merge", commit_title: TITLE, commit_message: "" },
        },
      ]);
      await annotate(
        `GitHub refusal: ${outcome.text}; outbound requests: ${JSON.stringify(batch.sent)}`,
      );
    },
  );

  it("does not send if the approval is held at dispatch", async ({ annotate }) => {
    const batch = await onBatch();
    await batch.check();
    const outcome = await batch.click({
      head: HEAD,
      prNumber: PULL,
      unattended: false,
      beforeDispatch: () => "The merge approval was withdrawn.",
    });
    expect(outcome).toMatchObject({ ok: false, stop: "withdrawn" });
    expect(batch.sent).toEqual([]);
    await annotate(
      `Approval outcome: ${outcome.text}; outbound requests: ${JSON.stringify(batch.sent)}`,
    );
  });

  it("does not carry approval from the checked head to a repaired head", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.setHead(LATER);
    const outcome = await batch.click({
      head: LATER,
      prNumber: PULL,
      unattended: false,
      beforeDispatch: () => undefined,
    });
    expect(outcome).toMatchObject({ ok: false, stop: "moved" });
    expect(batch.sent).toEqual([]);
  });

  it("does not use an older ordinary review once the batch requires a merge commit", async () => {
    const batch = await onBatch();
    await batch.service.checkTool.checkForCrew(taskId, { pull: PULL });
    const ordinary = batch.selected();
    await batch.check();
    expect(await batch.service.reviews.reviewGate(taskId, ordinary)).toMatch(
      /pinned merge-commit review/,
    );
    expect(await batch.service.reviews.mergeReview(taskId, ordinary)).toMatchObject({ ok: false });
    expect(batch.sent).toEqual([]);
  });

  it("does not send if required checks no longer pass", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setChecks([{ name: "linux-checks", status: "completed", conclusion: "failure" }]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });
});

it("does not let an older home silently turn a pinned batch into an ordinary merge review", async () => {
  const tasks = new PlacedTasks(scratchDir("pinned-merge-commit-"));
  const folders = tasks.ensure(taskId);
  let homeChanges: string[] = [];
  const received: unknown[] = [];
  const asks: TaskAsks = {
    task: taskId,
    call: async (channel, fields) => {
      expect(channel).toBe("inf:work:check-change");
      const [request] = WORK_TOOL_REQUESTS["inf:work:check-change"].request.parse([
        { task: taskId, ...fields },
      ]);
      received.push(request.input);
      return { text: "Merge review prepared." };
    },
    withDeadline: (_channel, run, signal) => run(signal ?? new AbortController().signal),
    log: () => {},
  };
  const { onCheckChange } = toolCallbacks(asks, folders, { tasks, homeChanges: () => homeChanges });
  if (!onCheckChange) throw new Error("no check command was bound");

  expect(await onCheckChange({ pull: PULL, mergeCommit: HEAD })).toMatch(
    /No merge review was prepared/,
  );
  expect(received).toEqual([]);
  homeChanges = ["pinned-merge-commit"];
  await onCheckChange({ pull: PULL, mergeCommit: HEAD });
  expect(received).toEqual([{ pull: PULL, mergeCommit: HEAD }]);
});
