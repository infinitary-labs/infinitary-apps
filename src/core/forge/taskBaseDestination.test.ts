import { join } from "node:path";
import type { MergeGuard } from "@core/orchestrator/mergeOutcome";
import { describe, expect, it, vi } from "vitest";
import {
  arrange,
  BRANCH as STORY_BRANCH,
  HEAD as STORY_HEAD,
  TASK as STORY_TASK,
} from "../../../tests/helpers/changePresentationsHarness";
import { freshDatabase } from "../../../tests/helpers/database";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { ChangeContext } from "../orchestrator/changeContext";
import { createChangeDelivery } from "../orchestrator/changeDelivery";
import { DraftReadiness } from "../orchestrator/draftReadiness";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { type ForgeChange, ForgeDestinationMoved, ForgeError } from "./forge";
import { BitbucketForge } from "./providers/bitbucket/bitbucketForge";
import { DataCenterForge } from "./providers/bitbucket/dataCenterForge";
import { GitHubForge } from "./providers/github/githubForge";
import { GitLabForge } from "./providers/gitlab/gitlabForge";

const HEAD = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const MERGED = "c".repeat(40);
const TASK_ID = "ab12cd34";
const BRANCH = `fm/task-${TASK_ID}`;
const DC_HOST = "bitbucket.example.com";
const DC_SERVER = `https://${DC_HOST}`;
const DC_REPO = "/rest/api/latest/projects/PRJ/repos/meter";
const DC_REPO_JSON = { id: 42, slug: "meter", project: { key: "PRJ", type: "NORMAL" } };

type RecordedRequest = { method: string; path: string; body: unknown };

function dataCenterPr(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    version: 3,
    title: "fix: meter reading",
    description: "Original description.",
    state: "OPEN",
    open: true,
    closed: false,
    draft: false,
    fromRef: {
      id: `refs/heads/${BRANCH}`,
      displayId: BRANCH,
      latestCommit: HEAD,
      repository: DC_REPO_JSON,
    },
    toRef: {
      id: "refs/heads/release/2.x",
      displayId: "release/2.x",
      latestCommit: BASE_SHA,
      repository: DC_REPO_JSON,
    },
    reviewers: [],
    links: { self: [{ href: `${DC_SERVER}/projects/PRJ/repos/meter/pull-requests/7` }] },
    ...overrides,
  };
}

function githubPr(overrides: Record<string, unknown> = {}) {
  return {
    number: 23,
    node_id: "PR_kwDO23",
    state: "open",
    draft: false,
    title: "fix: meter reading",
    body: "Original description.",
    html_url: "https://github.com/acme/meter/pull/23",
    mergeable: true,
    mergeable_state: "clean",
    head: { ref: BRANCH, sha: HEAD, repo: { full_name: "acme/meter", id: 1 } },
    base: { ref: "release/2.x" },
    ...overrides,
  };
}

function recordFetch(respond: (method: string, path: string, body: unknown) => Response): {
  fetcher: typeof fetch;
  calls: RecordedRequest[];
} {
  const calls: RecordedRequest[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const path = `${url.pathname}${url.search}`;
    calls.push({ method, path, body });
    return respond(method, path, body);
  });
  return { fetcher, calls };
}

function taskHarness(input: {
  origin: string;
  forge: () => DataCenterForge | GitHubForge;
  baseBranch?: string;
}) {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true });
  const root = scratchDir("infinitary-task-base-provider-");
  const repos = new RepoRegistry(db, join(root, "fleet"));
  seedProject(db, {
    id: "repo-meter",
    name: "meter",
    path: root,
    origin: input.origin,
    delivery: "direct-pr",
  });
  seedTask(tasks, {
    id: TASK_ID,
    title: "Fix meter reading",
    prompt: "fix it",
    repoId: "repo-meter",
    repoDir: root,
    worktreeDir: root,
    branch: BRANCH,
    status: "idle",
    shape: { kind: "implement", ...(input.baseBranch ? { base_branch: input.baseBranch } : {}) },
  });
  const delivery = createChangeDelivery({
    tasks,
    repos,
    forgeFor: () => input.forge(),
    validateRange: async () => {},
  });
  return { tasks, repos, delivery };
}

// Intent: issue #336 — a task's own pull request goes only onto the base branch
// the task names, verified through the real forge providers' final rereads before
// any merge, draft-ready mutation or description write leaves the app.
describe("Bitbucket Data Center putIn destination guard through orchestrator merges", () => {
  function dcFixture(
    baseAtCall: (info: { prReads: number; waysRead: boolean }) => { base: string; version: number },
  ) {
    let prReads = 0;
    let waysRead = false;
    const { fetcher, calls } = recordFetch((method, path) => {
      if (method === "GET" && path.startsWith(`${DC_REPO}/pull-requests?`)) {
        return Response.json({ values: [dataCenterPr()] });
      }
      if (method === "GET" && path === `${DC_REPO}/pull-requests/7`) {
        prReads += 1;
        const { base, version } = baseAtCall({ prReads, waysRead });
        return Response.json(
          dataCenterPr({
            version,
            toRef: {
              id: `refs/heads/${base}`,
              displayId: base,
              latestCommit: BASE_SHA,
              repository: DC_REPO_JSON,
            },
          }),
        );
      }
      if (method === "GET" && path === `${DC_REPO}/pull-requests/7/merge`) {
        return Response.json({ canMerge: true, conflicted: false, outcome: "CLEAN", vetoes: [] });
      }
      if (method === "GET" && path.startsWith(`/rest/build-status/latest/commits/${HEAD}`)) {
        return Response.json({
          values: [{ key: "ci", name: "ci", state: "SUCCESSFUL", dateAdded: 100 }],
          isLastPage: true,
        });
      }
      if (method === "GET" && path === `${DC_REPO}/settings/pull-requests`) {
        waysRead = true;
        return Response.json({ mergeConfig: { strategies: [{ id: "squash", enabled: true }] } });
      }
      if (method === "POST" && path.startsWith(`${DC_REPO}/pull-requests/7/merge`)) {
        return Response.json(
          dataCenterPr({
            state: "MERGED",
            version: 4,
            properties: { mergeCommit: { id: MERGED } },
          }),
        );
      }
      return Response.json(
        { errors: [{ message: `unexpected ${method} ${path}` }] },
        { status: 404 },
      );
    });
    const forge = new DataCenterForge(
      { kind: "bitbucket", host: DC_HOST, owner: "scm/prj", name: "meter", dir: "" },
      { token: async () => "dc-token", serverUrl: DC_SERVER, fetch: fetcher },
    );
    const harness = taskHarness({
      origin: `${DC_SERVER}/scm/prj/meter.git`,
      forge: () => forge,
      baseBranch: "release/2.x",
    });
    harness.repos.stampKnownHosts([{ host: DC_HOST, kind: "bitbucket" }]);
    seedDelivery(harness.tasks, TASK_ID, {
      prNumber: 7,
      prUrl: `${DC_SERVER}/projects/PRJ/repos/meter/pull-requests/7`,
      headSha: HEAD,
    });
    return { ...harness, calls, forge };
  }

  it("refuses ordinary merge when Data Center's final putIn reread sees another target at the same head", async () => {
    // waysRead turns true right before forge.putIn runs its own final GET /pull-requests/7.
    const { delivery, calls } = dcFixture(({ waysRead }) =>
      waysRead ? { base: "main", version: 4 } : { base: "release/2.x", version: 3 },
    );
    const guard: MergeGuard = {
      approval: "appr-1",
      head: HEAD,
      prNumber: 7,
      unattended: false,
      beforeDispatch: () => undefined,
    };
    const outcome = await delivery.merges.merge(TASK_ID, guard);
    expect(outcome).toMatchObject({ ok: false, stop: "identity" });
    expect(outcome.text).toContain("now targets main, not release/2.x");
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("refuses a named merge review when Data Center's final putIn reread sees another target at the same head", async () => {
    const { delivery, tasks, calls } = dcFixture(({ waysRead }) =>
      waysRead ? { base: "main", version: 4 } : { base: "release/2.x", version: 3 },
    );
    await delivery.checkTool.checkForCrew(TASK_ID, { pull: 7 });
    const review = tasks.get(TASK_ID)?.delivery?.mergeReviews?.[0];
    if (!review) throw new Error("expected a stored merge review");
    expect(review.base).toBe("release/2.x");
    const outcome = await delivery.reviews.mergeReview(TASK_ID, review.id);
    expect(outcome).toMatchObject({ ok: false, stop: "identity" });
    expect(outcome.text).toContain("now targets main, not release/2.x");
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("merges at the read version when Data Center's final reread confirms the chosen base", async () => {
    const { delivery, calls } = dcFixture(() => ({ base: "release/2.x", version: 3 }));
    const outcome = await delivery.merges.merge(TASK_ID);
    expect(outcome.ok, outcome.text).toBe(true);
    const merges = calls.filter((call) => call.method === "POST");
    expect(merges).toHaveLength(1);
    expect(merges[0]?.path).toBe(`${DC_REPO}/pull-requests/7/merge?version=3`);
  });
});

describe("provider final-reread destination guards for markReady and updateChangeBody", () => {
  function providerFor(
    kind: "github" | "gitlab" | "bitbucket" | "datacenter",
    readBase: () => string,
  ) {
    const writes: RecordedRequest[] = [];
    const { fetcher } = recordFetch((method, path, body) => {
      const isWrite =
        method === "PUT" ||
        method === "PATCH" ||
        (method === "POST" && (path === "/graphql" || path.endsWith("/merge")));
      if (isWrite) writes.push({ method, path, body });
      if (kind === "github") {
        if (method === "GET" && path === "/repos/acme/meter/pulls/23")
          return Response.json(githubPr({ draft: true, base: { ref: readBase() } }));
        if (method === "PATCH" && path === "/repos/acme/meter/pulls/23")
          return Response.json(githubPr({ base: { ref: readBase() } }));
        if (method === "POST" && path === "/graphql")
          return Response.json({
            data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
          });
      }
      if (kind === "gitlab") {
        const mr = (draft: boolean) => ({
          iid: 23,
          state: "opened",
          draft,
          title: draft ? "Draft: fix: meter reading" : "fix: meter reading",
          description: "Original description.",
          source_branch: BRANCH,
          target_branch: readBase(),
          sha: HEAD,
          web_url: "https://gitlab.com/acme/meter/-/merge_requests/23",
        });
        if (method === "GET" && path.endsWith("/merge_requests/23")) return Response.json(mr(true));
        if (method === "PUT" && path.endsWith("/merge_requests/23"))
          return Response.json(mr(false));
      }
      if (kind === "bitbucket") {
        const pr = (draft: boolean) => ({
          id: 23,
          state: "OPEN",
          draft,
          title: "fix: meter reading",
          description: "Original description.",
          source: { branch: { name: BRANCH }, commit: { hash: HEAD } },
          destination: { branch: { name: readBase() } },
          links: { html: { href: "https://bitbucket.org/acme/meter/pull-requests/23" } },
        });
        if (method === "GET" && path.includes("/pullrequests/23")) return Response.json(pr(true));
        if (method === "PUT" && path.includes("/pullrequests/23")) return Response.json(pr(false));
        if (method === "GET" && path.includes(`/commit/${HEAD}`))
          return Response.json({ hash: HEAD });
      }
      if (kind === "datacenter") {
        const pr = (draft: boolean) =>
          dataCenterPr({
            id: 23,
            draft,
            toRef: {
              id: `refs/heads/${readBase()}`,
              displayId: readBase(),
              latestCommit: BASE_SHA,
              repository: DC_REPO_JSON,
            },
          });
        if (method === "GET" && path === `${DC_REPO}/pull-requests/23`)
          return Response.json(pr(true));
        if (method === "PUT" && path === `${DC_REPO}/pull-requests/23`)
          return Response.json(pr(false));
      }
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });

    const forge =
      kind === "github"
        ? new GitHubForge(
            { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
            { token: async () => "gh-token", fetch: fetcher },
          )
        : kind === "gitlab"
          ? new GitLabForge(
              { kind: "gitlab", host: "gitlab.com", owner: "acme", name: "meter", dir: "" },
              {
                token: async () => "gl-token",
                apiBaseUrl: "https://gitlab.com/api/v4",
                fetch: fetcher,
              },
            )
          : kind === "bitbucket"
            ? new BitbucketForge(
                { kind: "bitbucket", host: "bitbucket.org", owner: "acme", name: "meter", dir: "" },
                {
                  token: async () => "bb-token",
                  apiBaseUrl: "https://api.bitbucket.org/2.0",
                  fetch: fetcher,
                },
              )
            : new DataCenterForge(
                { kind: "bitbucket", host: DC_HOST, owner: "scm/prj", name: "meter", dir: "" },
                { token: async () => "dc-token", serverUrl: DC_SERVER, fetch: fetcher },
              );
    const change: ForgeChange = {
      number: 23,
      url: null,
      branch: BRANCH,
      headSha: HEAD,
      title: "fix: meter reading",
      body: "Original description.",
      draft: true,
      base: "release/2.x",
      destination: "release/2.x",
    };
    return { forge, change, writes };
  }

  it.each(["github", "gitlab", "bitbucket", "datacenter"] as const)(
    "%s refuses markReady and updateChangeBody on a retargeted final reread and sends both back on release/2.x",
    async (kind) => {
      let base = "main";
      const { forge, change, writes } = providerFor(kind, () => base);
      const beforeSend = vi.fn();
      await expect(forge.markReady(change, beforeSend)).rejects.toBeInstanceOf(
        ForgeDestinationMoved,
      );
      expect(beforeSend).not.toHaveBeenCalled();
      await expect(forge.updateChangeBody(change, "Updated description.")).rejects.toMatchObject({
        outcome: "failed",
        failure: "refused",
      });
      expect(writes).toEqual([]);

      // Back on the chosen destination, both writes go through.
      base = "release/2.x";
      await forge.markReady(change, beforeSend);
      expect(beforeSend).toHaveBeenCalledOnce();
      await forge.updateChangeBody(change, "Updated description.");
      expect(writes).toHaveLength(2);
    },
  );
});

describe("saved-story, plain-description and draft readiness refusals on same-head retarget", () => {
  it("stops a saved-story publish before uploading attachments on a wrong base, and refuses a late retarget before PATCH", async () => {
    const at = await arrange({ shape: { kind: "implement", base_branch: "release/2.x" } });
    const revision = await at.prepare();
    let listBase = "main";
    let rereadBase = "main";
    const storyRepo = "/repos/example-studio/evidence-sample";
    const { fetcher, calls } = recordFetch((method, path) => {
      if (method === "GET" && path === storyRepo)
        return Response.json({
          id: 1422452335,
          full_name: "example-studio/evidence-sample",
          private: false,
        });
      if (method === "GET" && path.startsWith(`${storyRepo}/git/ref/heads/`))
        return Response.json({ object: { type: "commit", sha: STORY_HEAD } });
      if (method === "GET" && path.startsWith(`${storyRepo}/pulls?`))
        return Response.json([
          githubPr({
            number: 23,
            title: "feat: share the change story",
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: listBase },
          }),
        ]);
      if (method === "GET" && path === `${storyRepo}/pulls/23`)
        return Response.json(
          githubPr({
            number: 23,
            title: "feat: share the change story",
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: rereadBase },
          }),
        );
      if (method === "PATCH" && path === `${storyRepo}/pulls/23`)
        return Response.json(
          githubPr({
            number: 23,
            title: "feat: share the change story",
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: rereadBase },
          }),
        );
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const github = new GitHubForge(
      {
        kind: "github",
        host: "github.com",
        owner: "example-studio",
        name: "evidence-sample",
        dir: "",
      },
      { token: async () => "gh-token", fetch: fetcher },
    );
    const attachments = at.forge.attachments;
    if (!attachments) throw new Error("expected story attachments");
    Object.assign(github, {
      attachments,
      storyDestination: () => attachments.destination(),
    });

    // Known wrong base at first changeFor: refuses before any upload or PATCH.
    await expect(
      at.service.publish(
        STORY_TASK,
        revision,
        github,
        STORY_BRANCH,
        "feat: share the change story",
      ),
    ).rejects.toThrow(/merges into main, not release\/2\.x/);
    expect(at.upload).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);

    // Retargeted only on GitHubForge.updateChangeBody's own final GET reread: ZERO PATCH sent.
    listBase = "release/2.x";
    rereadBase = "main";
    await expect(
      at.service.publish(
        STORY_TASK,
        revision,
        github,
        STORY_BRANCH,
        "feat: share the change story",
      ),
    ).rejects.toThrow(/now targets main, not release\/2\.x/);
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);

    // Positive path: back on release/2.x, PATCH sends and read-back confirms.
    rereadBase = "release/2.x";
    let writtenBody = "";
    const { fetcher: confirmFetcher, calls: confirmCalls } = recordFetch((method, path, body) => {
      if (method === "GET" && path === storyRepo)
        return Response.json({
          id: 1422452335,
          full_name: "example-studio/evidence-sample",
          private: false,
        });
      if (method === "GET" && path.startsWith(`${storyRepo}/git/ref/heads/`))
        return Response.json({ object: { type: "commit", sha: STORY_HEAD } });
      if (method === "GET" && path.startsWith(`${storyRepo}/pulls?`))
        return Response.json([
          githubPr({
            number: 23,
            title: "feat: share the change story",
            body: writtenBody || "Original description.",
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: "release/2.x" },
          }),
        ]);
      if (method === "GET" && path === `${storyRepo}/pulls/23`)
        return Response.json(
          githubPr({
            number: 23,
            title: "feat: share the change story",
            body: writtenBody || "Original description.",
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: "release/2.x" },
          }),
        );
      if (method === "PATCH" && path === `${storyRepo}/pulls/23`) {
        writtenBody = (body as { body?: string })?.body ?? "";
        return Response.json(
          githubPr({
            number: 23,
            title: "feat: share the change story",
            body: writtenBody,
            head: {
              ref: STORY_BRANCH,
              sha: STORY_HEAD,
              repo: { full_name: "example-studio/evidence-sample", id: 1422452335 },
            },
            base: { ref: "release/2.x" },
          }),
        );
      }
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const githubOk = new GitHubForge(
      {
        kind: "github",
        host: "github.com",
        owner: "example-studio",
        name: "evidence-sample",
        dir: "",
      },
      { token: async () => "gh-token", fetch: confirmFetcher },
    );
    Object.assign(githubOk, {
      attachments,
      storyDestination: () => attachments.destination(),
    });
    const published = await at.service.publish(
      STORY_TASK,
      revision,
      githubOk,
      STORY_BRANCH,
      "feat: share the change story",
    );
    expect(published.number).toBe(23);
    expect(confirmCalls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("refuses plain-description open_change when GitHubForge.updateChangeBody rereads a retargeted PR", async () => {
    let rereadBase = "main";
    let currentBody = "Original description.";
    const { fetcher, calls } = recordFetch((method, path, body) => {
      if (method === "GET" && path.startsWith("/repos/acme/meter/pulls?"))
        return Response.json([githubPr({ body: currentBody, base: { ref: "release/2.x" } })]);
      if (method === "GET" && path === "/repos/acme/meter/pulls/23")
        return Response.json(githubPr({ body: currentBody, base: { ref: rereadBase } }));
      if (method === "PATCH" && path === "/repos/acme/meter/pulls/23") {
        currentBody = (body as { body?: string })?.body ?? currentBody;
        return Response.json(githubPr({ body: currentBody, base: { ref: rereadBase } }));
      }
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: fetcher },
    );
    const { delivery } = taskHarness({
      origin: "https://github.com/acme/meter.git",
      forge: () => forge,
      baseBranch: "release/2.x",
    });

    const refused = await delivery.publication.open(TASK_ID, {
      title: "fix: meter reading",
      body: "New description.",
    });
    expect(refused).toContain("now targets main, not release/2.x");
    expect(calls.filter((call) => call.method === "PATCH")).toEqual([]);

    // Positive path back on release/2.x.
    rereadBase = "release/2.x";
    const updated = await delivery.publication.open(TASK_ID, {
      title: "fix: meter reading",
      body: "New description.",
    });
    expect(updated).not.toContain("not replaced");
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  });

  it("keeps a review draft and its approval unspent when retargeted on pull or markReady reread", async () => {
    let pullBase = "main";
    let markReadyBase = "main";
    let draft = true;
    const { fetcher, calls } = recordFetch((method, path, body) => {
      if (method === "GET" && path.startsWith("/repos/acme/meter/pulls?"))
        return Response.json([githubPr({ draft, base: { ref: "release/2.x" } })]);
      if (method === "GET" && path === "/repos/acme/meter/pulls/23") {
        // Odd calls are forge.pull (checks + sendForReview); calls after sendForReview's pull are markReady.
        const count = calls.filter(
          (c) => c.method === "GET" && c.path === "/repos/acme/meter/pulls/23",
        ).length;
        const base = count === 3 ? markReadyBase : pullBase;
        return Response.json(
          githubPr({ draft, mergeable_state: draft ? "draft" : "blocked", base: { ref: base } }),
        );
      }
      if (method === "GET" && path.includes("/check-runs"))
        return Response.json({ total_count: 0, check_runs: [] });
      if (method === "GET" && path.includes("/status")) return Response.json({ statuses: [] });
      if (method === "GET" && path.includes("/actions/runs"))
        return Response.json({ total_count: 0, workflow_runs: [] });
      if (method === "GET" && path.includes("/contents/"))
        return Response.json({ message: "not found" }, { status: 404 });
      if (method === "POST" && path === "/graphql") {
        const query = String((body as { query?: string })?.query ?? "");
        if (query.includes("markPullRequestReadyForReview")) {
          draft = false;
          return Response.json({
            data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
          });
        }
        return Response.json({
          data: {
            repository: {
              pullRequest: {
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                latestReviews: { nodes: [] },
              },
            },
          },
        });
      }
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: fetcher },
    );
    const { tasks, delivery } = taskHarness({
      origin: "https://github.com/acme/meter.git",
      forge: () => forge,
      baseBranch: "release/2.x",
    });
    seedDelivery(tasks, TASK_ID, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: HEAD,
      reviewDraft: { number: 23, draft: true },
    });
    const guard: MergeGuard = {
      approval: "appr-draft",
      head: HEAD,
      prNumber: 23,
      unattended: false,
      beforeDispatch: vi.fn(() => undefined),
    };
    const readyMutations = () =>
      calls.filter(
        (c) =>
          c.method === "POST" &&
          c.path === "/graphql" &&
          String((c.body as { query?: string })?.query ?? "").includes(
            "markPullRequestReadyForReview",
          ),
      );

    // 1. Retarget visible on pull read: stops before markReady, draft & approval-send stay unspent.
    const first = await delivery.merges.merge(TASK_ID, guard);
    expect(first).toMatchObject({ ok: false, stop: "identity" });
    expect(first.text).toContain("merges into main, not release/2.x");
    expect(readyMutations()).toEqual([]);
    expect(tasks.get(TASK_ID)?.delivery?.reviewDraft).toEqual({ number: 23, draft: true });
    expect(guard.beforeDispatch).not.toHaveBeenCalled();

    // 2. Retarget only on GitHubForge.markReady's own reread: stops before GraphQL mutation, unspent.
    calls.length = 0;
    pullBase = "release/2.x";
    markReadyBase = "main";
    const second = await delivery.merges.merge(TASK_ID, guard);
    expect(second).toMatchObject({ ok: false, stop: "identity" });
    expect(second.text).toContain("now targets main, not release/2.x");
    expect(readyMutations()).toEqual([]);
    expect(tasks.get(TASK_ID)?.delivery?.reviewDraft).toEqual({ number: 23, draft: true });
    expect(guard.beforeDispatch).not.toHaveBeenCalled();

    // 3. Back on release/2.x: sends markPullRequestReadyForReview once.
    calls.length = 0;
    markReadyBase = "release/2.x";
    await delivery.merges.merge(TASK_ID, guard);
    expect(readyMutations()).toHaveLength(1);
    expect(tasks.get(TASK_ID)?.delivery?.reviewDraft?.draft).toBe(false);
  });

  it("holds a prerequisite draft on a fresh retarget and on markReady reread, then graduates back on release/2.x", async () => {
    let pullBase = "main";
    let markReadyBase = "main";
    let draft = true;
    const { fetcher, calls } = recordFetch((method, path, body) => {
      if (method === "GET" && path === "/repos/acme/meter/pulls/23") {
        const count = calls.filter(
          (c) => c.method === "GET" && c.path === "/repos/acme/meter/pulls/23",
        ).length;
        const base = count >= 2 ? markReadyBase : pullBase;
        return Response.json(
          githubPr({ draft, mergeable_state: draft ? "draft" : "clean", base: { ref: base } }),
        );
      }
      if (method === "GET" && path.includes("/contents/"))
        return Response.json({ message: "not found" }, { status: 404 });
      if (method === "POST" && path === "/graphql") {
        const query = String((body as { query?: string })?.query ?? "");
        if (query.includes("markPullRequestReadyForReview")) {
          draft = false;
          return Response.json({
            data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } },
          });
        }
        return Response.json({
          data: {
            repository: {
              pullRequest: {
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                latestReviews: { nodes: [] },
              },
            },
          },
        });
      }
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: fetcher },
    );
    const { tasks, repos } = taskHarness({
      origin: "https://github.com/acme/meter.git",
      forge: () => forge,
      baseBranch: "release/2.x",
    });
    const readiness = new DraftReadiness(
      new ChangeContext({ tasks, repos, forgeFor: () => forge }),
    );
    const proof = noSurfaceProof(HEAD);
    seedDelivery(tasks, TASK_ID, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: HEAD,
      reviewSha: HEAD,
      reviewVerdict: "pass",
      liveValidation: {
        ...proof,
        permissions: [
          {
            state: "succeeded",
            at: 1,
            scenario: {
              id: "task-base-delivery",
              source: "issue #336",
              importance: "required",
              action: "open prerequisite draft PR",
              expected: "draft graduates on release/2.x",
              adverse: "holds when retargeted",
              environment: "unit stub",
              signal: "GraphQL ready call",
              boundary: "draft readiness",
            },
            request: {
              kind: "effect",
              id: "prereq-1",
              head: HEAD,
              scenario: "task-base-delivery",
              action: "open draft PR",
              destination: "acme/meter",
              audience: "collaborators",
              visibility: "others",
              persistent: true,
              purpose: "check draft",
              lastingEffects: "draft PR",
              cleanup: "close",
              access: "github",
              preChange: false,
              prerequisitePublication: true,
              publication: { repoId: "repo-meter", branch: BRANCH },
            },
          },
        ],
      },
    });
    const captured: ForgeChange = {
      number: 23,
      url: "https://github.com/acme/meter/pull/23",
      branch: BRANCH,
      headSha: HEAD,
      title: "fix: meter reading",
      draft: true,
      base: "release/2.x",
    };
    const readyMutations = () =>
      calls.filter(
        (c) =>
          c.method === "POST" &&
          c.path === "/graphql" &&
          String((c.body as { query?: string })?.query ?? "").includes(
            "markPullRequestReadyForReview",
          ),
      );

    // 1. Captured change still names release/2.x, fresh pull sees main: no ready write, draft stays unspent.
    const first = await readiness.readyPrerequisite(TASK_ID, forge, captured);
    expect(first.draft).toBe(true);
    expect(first.base).toBe("main");
    expect(readyMutations()).toEqual([]);
    expect(tasks.get(TASK_ID)?.delivery?.validationReadiness).toBeUndefined();

    // 2. Fresh pull sees release/2.x, markReady's own reread sees main: no ready write, never marked ready/unknown.
    calls.length = 0;
    pullBase = "release/2.x";
    markReadyBase = "main";
    const second = await readiness.readyPrerequisite(TASK_ID, forge, captured);
    expect(second.draft).toBe(true);
    expect(readyMutations()).toEqual([]);
    expect(tasks.get(TASK_ID)?.delivery?.validationReadiness?.state).toBe("not-applied");

    // 3. Back on release/2.x: graduates cleanly to ready.
    calls.length = 0;
    markReadyBase = "release/2.x";
    const third = await readiness.readyPrerequisite(TASK_ID, forge, captured);
    expect(third.draft).toBe(false);
    expect(readyMutations()).toHaveLength(1);
    expect(tasks.get(TASK_ID)?.delivery?.validationReadiness?.state).toBe("ready");
  });

  it("refuses an ordinary captain-click merge on a ready review-draft reread or queue-removal resume retarget, then merges back on release/2.x", async () => {
    let secondPullBase = "main";
    const { fetcher, calls } = recordFetch((method, path, body) => {
      if (method === "GET" && path === "/repos/acme/meter")
        return Response.json({
          allow_squash_merge: true,
          allow_merge_commit: false,
          allow_rebase_merge: false,
          default_branch: "main",
        });
      if (method === "GET" && path.startsWith("/repos/acme/meter/pulls?"))
        return Response.json([githubPr({ draft: false, base: { ref: "release/2.x" } })]);
      if (method === "GET" && path === "/repos/acme/meter/pulls/23") {
        const count = calls.filter(
          (c) => c.method === "GET" && c.path === "/repos/acme/meter/pulls/23",
        ).length;
        // Call 1 is checks.run (on-base); call 2 is sendForReview or handedOver (fresh read).
        return Response.json(
          githubPr({
            draft: false,
            mergeable_state: "clean",
            base: { ref: count >= 2 ? secondPullBase : "release/2.x" },
          }),
        );
      }
      if (method === "GET" && path.includes("/check-runs"))
        return Response.json({
          total_count: 1,
          check_runs: [{ name: "ci", status: "completed", conclusion: "success" }],
        });
      if (method === "GET" && path.includes("/status")) return Response.json({ statuses: [] });
      if (method === "GET" && path.includes("/actions/runs"))
        return Response.json({ total_count: 0, workflow_runs: [] });
      if (method === "GET" && path.includes("/contents/"))
        return Response.json({ message: "not found" }, { status: 404 });
      if (method === "POST" && path === "/graphql") {
        const query = String((body as { query?: string })?.query ?? "");
        if (query.includes("isInMergeQueue"))
          return Response.json({
            data: { repository: { pullRequest: { isInMergeQueue: false } } },
          });
        return Response.json({
          data: {
            repository: {
              pullRequest: {
                reviewDecision: null,
                reviewRequests: { nodes: [] },
                latestReviews: { nodes: [] },
              },
            },
          },
        });
      }
      if (method === "PUT" && path === "/repos/acme/meter/pulls/23/merge-async")
        return Response.json({ status: "merged", details: { sha: MERGED } });
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const forge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: fetcher, sleep: async () => {} },
    );
    const { tasks, delivery } = taskHarness({
      origin: "https://github.com/acme/meter.git",
      forge: () => forge,
      baseBranch: "release/2.x",
    });
    const mergeWrites = () =>
      calls.filter(
        (c) => c.method === "PUT" && (c.path.endsWith("/merge") || c.path.endsWith("/merge-async")),
      );

    // 1. Ordinary captain-click merge (no saved story): recorded review draft is already ready,
    // and sendForReview's fresh pull read sees a retarget to main.
    seedDelivery(tasks, TASK_ID, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: HEAD,
      reviewDraft: { number: 23, draft: false },
    });
    const draftGuard: MergeGuard = {
      approval: "appr-ready-draft",
      head: HEAD,
      prNumber: 23,
      unattended: false,
      beforeDispatch: vi.fn(() => undefined),
    };
    const draftRefused = await delivery.merges.merge(TASK_ID, draftGuard);
    expect(draftRefused).toMatchObject({ ok: false, stop: "identity" });
    expect(draftRefused.text).toContain("merges into main, not release/2.x");
    expect(mergeWrites()).toEqual([]);

    // 2. Host merge-queue removal resume: handedOver's fresh pull read sees a retarget to main.
    calls.length = 0;
    seedDelivery(tasks, TASK_ID, {
      prNumber: 23,
      prUrl: "https://github.com/acme/meter/pull/23",
      headSha: HEAD,
      reviewDraft: undefined,
    });
    const handedGuard: MergeGuard = {
      approval: "appr-handed",
      head: HEAD,
      prNumber: 23,
      unattended: false,
      handed: () => ({ answered: true }),
      beforeDispatch: vi.fn(() => undefined),
    };
    const handedRefused = await delivery.merges.merge(TASK_ID, handedGuard);
    expect(handedRefused).toMatchObject({ ok: false, stop: "identity" });
    expect(handedRefused.text).toContain("merges into main, not release/2.x");
    expect(mergeWrites()).toEqual([]);

    // 3. Positive path back on release/2.x: merges cleanly.
    calls.length = 0;
    secondPullBase = "release/2.x";
    const merged = await delivery.merges.merge(TASK_ID, handedGuard);
    expect(merged).toMatchObject({ ok: true, receipt: { head: HEAD, sha: MERGED } });
    expect(mergeWrites()).toHaveLength(1);
  });

  it("rechecks a bound destination before GitHub's delayed queue and Enterprise direct fallbacks without replaying an unknown result", async () => {
    const bound: ForgeChange = {
      number: 23,
      url: "https://github.com/acme/meter/pull/23",
      branch: BRANCH,
      headSha: HEAD,
      title: "fix: meter reading",
      base: "release/2.x",
      destination: "release/2.x",
    };

    // 1. Delayed merge-queue fallback: poll reports merge-queue refusal, reread sees main -> no 2nd send.
    let rereadBase = "main";
    let asyncSends = 0;
    const queue = recordFetch((method, path, body) => {
      if (method === "PUT" && path === "/repos/acme/meter/pulls/23/merge-async") {
        asyncSends += 1;
        if ((body as { merge_action?: string })?.merge_action === "merge_queue")
          return Response.json({ status: "enqueued" });
        return Response.json({ status: "pending", details: { uuid: "op-queue" } });
      }
      if (method === "GET" && path === "/repos/acme/meter/pulls/23/merge-async/op-queue")
        return Response.json({
          status: "failed",
          details: { message: "Changes must be made through a merge queue." },
        });
      if (method === "GET" && path === "/repos/acme/meter/pulls/23")
        return Response.json(githubPr({ base: { ref: rereadBase } }));
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const queueForge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: queue.fetcher, sleep: async () => {} },
    );
    const queueErr = await queueForge.putIn(bound, HEAD, "squash").catch((e: unknown) => e);
    expect(queueErr).toBeInstanceOf(ForgeDestinationMoved);
    expect((queueErr as ForgeDestinationMoved).beforeSend).toBe(true);
    expect((queueErr as Error).message).toContain("now targets main, not release/2.x");
    expect(asyncSends).toBe(1);

    // Positive path: back on release/2.x, sends merge_action: "merge_queue" and returns queued.
    asyncSends = 0;
    rereadBase = "release/2.x";
    const queued = await queueForge.putIn(bound, HEAD, "squash");
    expect(queued).toEqual({ queued: true });
    expect(asyncSends).toBe(2);

    // 2. Enterprise Server direct fallback (404 on merge-async): reread sees main -> no PUT /merge.
    let directBase = "main";
    const enterprise = recordFetch((method, path) => {
      if (method === "PUT" && path === "/repos/acme/meter/pulls/23/merge-async")
        return Response.json({ message: "Not Found" }, { status: 404 });
      if (method === "GET" && path === "/repos/acme/meter/pulls/23")
        return Response.json(githubPr({ base: { ref: directBase } }));
      if (method === "PUT" && path === "/repos/acme/meter/pulls/23/merge")
        return Response.json({ merged: true, sha: MERGED });
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const enterpriseForge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: enterprise.fetcher, sleep: async () => {} },
    );
    const directErr = await enterpriseForge.putIn(bound, HEAD, "squash").catch((e: unknown) => e);
    expect(directErr).toBeInstanceOf(ForgeDestinationMoved);
    expect((directErr as ForgeDestinationMoved).beforeSend).toBe(true);
    expect((directErr as Error).message).toContain("now targets main, not release/2.x");
    expect(
      enterprise.calls.filter(
        (c) => c.method === "PUT" && c.path === "/repos/acme/meter/pulls/23/merge",
      ),
    ).toEqual([]);

    // Positive path: back on release/2.x, sends direct PUT /merge once.
    enterprise.calls.length = 0;
    directBase = "release/2.x";
    const directMerged = await enterpriseForge.putIn(bound, HEAD, "squash");
    expect(directMerged).toEqual({ sha: MERGED });
    expect(
      enterprise.calls.filter(
        (c) => c.method === "PUT" && c.path === "/repos/acme/meter/pulls/23/merge",
      ),
    ).toHaveLength(1);

    // 3. Unknown outcome (poll loses track with 404): never replays or triggers fallback.
    const unknown = recordFetch((method, path) => {
      if (method === "PUT" && path === "/repos/acme/meter/pulls/23/merge-async")
        return Response.json({ status: "pending", details: { uuid: "op-lost" } });
      if (method === "GET" && path === "/repos/acme/meter/pulls/23/merge-async/op-lost")
        return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json({ message: `unexpected ${method} ${path}` }, { status: 404 });
    });
    const unknownForge = new GitHubForge(
      { kind: "github", host: "github.com", owner: "acme", name: "meter", dir: "" },
      { token: async () => "gh-token", fetch: unknown.fetcher, sleep: async () => {} },
    );
    const unknownErr = await unknownForge.putIn(bound, HEAD, "squash").catch((e: unknown) => e);
    expect(unknownErr).toBeInstanceOf(ForgeError);
    expect((unknownErr as ForgeError).failure).toBe("transient");
    expect(unknown.calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(
      unknown.calls.filter((c) => c.method === "GET" && c.path === "/repos/acme/meter/pulls/23"),
    ).toEqual([]);
  });
});
