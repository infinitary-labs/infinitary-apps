import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { FmEvent } from "@shared/events";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import {
  githubIntegration,
  IntegrationSettingsStore,
  IntegrationsService,
} from "../../../integrations";
import { GithubGatewayService } from "../../../orchestrator/githubGateway";
import { Scheduler } from "../../../orchestrator/scheduler";
import { renderWake } from "../../../orchestrator/wakes";
import { openInMemoryDatabase } from "../../../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../../../storage/inboxStore";
import { ScheduleStore } from "../../../storage/scheduleStore";
import { TaskService } from "../../../tasks/taskService";
import { RepoRegistry } from "../../../workspace/repoRegistry";
import { HostCalls } from "../../hostCalls";
import { GitHubForge } from "./githubForge";

/**
 * Issue #3522: a participating thread is read at its
 * conversation, its review and its line comments, and a later comment in the
 * same second cannot hide an earlier one. These drive a rule through the real
 * Scheduler, integrations service, GitHub binding and gateway against a
 * stand-in that answers in GitHub's shapes. The maintainer comment is the one
 * a watch missed on pull request 1791.
 */

const REPO = "infinitary-labs/infinitary";
const OLD_REPO = "infinitary-labs/firstmate-3000";
const REPO_NUMBER = 1061840823;
const PULL = 1791;
const MAINTAINER = 8188905827;
const BOT = 8188905999;
const REVIEW = 8188905830;
const LINE = 8188905840;
const OWN = 8188905800;
const STORY = 8188905801;
const SHELL = 8188905802;
const LATE = 8188906001;
const OLD = 8188905700;
const WHEN = "2026-12-29T14:32:00Z";

type Row = {
  id: number;
  user: { login: string };
  body: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  submitted_at?: string;
  pull_request_review_id?: number;
  state?: string;
};

const page = (id: number, kind: "issuecomment" | "pullrequestreview" | "discussion_r") =>
  `https://github.com/${REPO}/pull/${PULL}#${kind}-${id}`;

const comment = (id: number, login: string, body: string, at = WHEN): Row => ({
  id,
  user: { login },
  body,
  html_url: page(id, "issuecomment"),
  created_at: at,
  updated_at: at,
});

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup() {
  const github = {
    moved: false,
    pollSeconds: 0,
    other: undefined as Row[] | undefined,
    limitedPull: undefined as number | undefined,
    notifications: [] as unknown[],
    comments: [] as Row[],
    lines: [] as Row[],
    reviews: [] as Row[],
  };
  const sent: string[] = [];
  const server = createServer(async (req, res) => {
    for await (const _ of req);
    const url = new URL(req.url ?? "/", "http://stand-in");
    sent.push(`${req.method} ${url.pathname}${url.search}`);
    const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(value));
    };
    if (github.moved && url.pathname.startsWith(`/repos/${OLD_REPO}/`)) {
      const rest = url.pathname.slice(`/repos/${OLD_REPO}`.length);
      json({ message: "Moved Permanently" }, 301, {
        Location: `http://${req.headers.host}/repositories/${REPO_NUMBER}${rest}${url.search}`,
      });
      return;
    }
    if (github.moved && url.pathname === `/repositories/${REPO_NUMBER}`) {
      json({ id: REPO_NUMBER, full_name: REPO });
      return;
    }
    if (url.pathname === "/notifications" || url.pathname === `/repos/${REPO}/notifications`) {
      json(
        github.notifications,
        200,
        github.pollSeconds ? { "X-Poll-Interval": String(github.pollSeconds) } : {},
      );
      return;
    }
    if (
      github.limitedPull !== undefined &&
      url.pathname.startsWith(`/repos/${REPO}/issues/${github.limitedPull}/`)
    ) {
      json({ message: "You have exceeded a secondary rate limit." }, 429);
      return;
    }
    if (github.other && url.pathname === `/repos/${REPO}/issues/8/comments`) {
      json(github.other);
      return;
    }
    const since = url.searchParams.get("since");
    const updatedSince = (rows: Row[]) =>
      rows.filter((row) => since === null || row.updated_at >= since);
    if (url.pathname === `/repos/${REPO}/issues/${PULL}/comments`) {
      json(updatedSince(github.comments));
      return;
    }
    if (url.pathname === `/repos/${REPO}/pulls/${PULL}/comments`) {
      json(updatedSince(github.lines));
      return;
    }
    if (url.pathname === `/repos/${REPO}/pulls/${PULL}/reviews`) {
      json(github.reviews);
      return;
    }
    json({ message: "Not Found" }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const root = scratchDir("fm-github-comments-");
  const db = openInMemoryDatabase();
  cleanup.push(() => {
    db.close();
  });
  let now = Date.parse("2026-12-29T14:30:00Z");
  const tasks = new TaskService({ db, strict: true, now: () => now });
  const hostCalls = new HostCalls({ now: () => now, log: () => {} });
  const gateway = new GithubGatewayService({
    tasks,
    repos: new RepoRegistry(db, join(root, "fleet")),
    forgeFor: () => {
      throw new Error("no project forge in this test");
    },
    accountForge: (host = "github.com") => {
      const apiBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const forge = new GitHubForge(
        { kind: "github", host, dir: "" },
        {
          apiBaseUrl,
          fetch: hostCalls.hearing("github", () => host, apiBaseUrl),
          token: async () => "gho_fixture_owned_by_app",
        },
      );
      forge.api.calls = hostCalls.share(() => host);
      return forge;
    },
    readChecks: async () => "",
    now: () => now,
    sleep: async () => {},
  });
  const integrations = new IntegrationsService({
    bindings: [
      githubIntegration({
        signIns: {
          stateOf: () => "ok",
          loginOf: () => "kunchenguid",
          checkNow: async () => {},
          signOut: () => {},
        },
        gateway: {
          read: (task, input, through) => gateway.read(task, input, through),
          write: (task, input, through) => gateway.write(task, input, through, true),
          readAsSeat: (input) => gateway.readAsSeat(input),
          writeAsSeat: (input) => gateway.writeAsSeat(input),
          readForLook: (input) => gateway.readForLook(input),
        },
        now: () => now,
      }),
    ],
    store: new IntegrationSettingsStore(join(root, "integrations")),
  });
  const store = new ScheduleStore(db);
  const inbox = new InboxStore(db);
  const startScheduler = () =>
    new Scheduler({
      store,
      notify: (wake, origin) => inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin),
      inbox,
      broadcastEvent: (_event: FmEvent) => {},
      now: () => now,
      events: {
        find: (integration, event) => integrations.listenable(integration, event),
        look: (integration, event, cursor, filter, connection) =>
          integrations.look(integration, event, cursor, filter, connection),
      },
    });
  let scheduler = startScheduler();
  const tick = async (step = 60_000) => {
    now += step;
    scheduler.tick(now);
    await scheduler.settled();
  };
  const skip = (ms: number) => {
    now += ms;
  };
  const served = () => inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => renderWake(row));
  const rule = (filter: Record<string, string> = {}) =>
    scheduler.create(
      { kind: "event", integration: "GitHub", event: "comment_received", filter },
      "Comments: {{events}}",
      true,
      "Comments",
    );
  const restart = () => {
    scheduler = startScheduler();
  };
  return { github, sent, tick, skip, served, rule, scheduler, restart };
}

function thread(updated = WHEN, pull = PULL, kind = "PullRequest") {
  return {
    updated_at: updated,
    repository: { full_name: REPO },
    subject: {
      title: "Please fix these four things",
      url: `https://api.github.com/repos/${REPO}/${kind === "Issue" ? "issues" : "pulls"}/${pull}`,
      latest_comment_url: `https://api.github.com/repos/${REPO}/issues/comments/${BOT}`,
      type: kind,
    },
  };
}

describe("GitHub's comment event", () => {
  it("places its cursor, then tells each new comment once across the three reads", async () => {
    const { github, sent, tick, served, rule, scheduler } = await setup();
    github.notifications = [thread("2026-12-29T14:00:00Z")];
    github.comments = [comment(OLD, "kunchenguid", "Earlier", "2026-12-29T14:00:00Z")];
    const record = rule();
    await tick();
    expect(served()).toEqual([]);
    const placed = scheduler.rule(record.id)?.cursor;
    expect(placed).toBeDefined();
    expect(sent.some((path) => path.includes("/notifications"))).toBe(false);

    github.notifications = [thread()];
    github.comments = [
      comment(OLD, "reviewer", "Earlier", "2026-12-29T14:00:00Z"),
      comment(MAINTAINER, "reviewer", "Please fix these four things"),
      comment(OWN, "kunchenguid", "I will take this"),
      comment(STORY, "infinitary", "<!-- infinitary-story:task-1:start -->\n## Why"),
      comment(BOT, "github-actions[bot]", "CI passed"),
    ];
    github.lines = [comment(LINE, "reviewer", "This line still fails")];
    github.reviews = [
      {
        ...comment(SHELL, "reviewer", ""),
        state: "COMMENTED",
        submitted_at: WHEN,
        html_url: page(SHELL, "pullrequestreview"),
      },
      {
        ...comment(REVIEW, "reviewer", "The approach looks right"),
        state: "APPROVED",
        submitted_at: WHEN,
        html_url: page(REVIEW, "pullrequestreview"),
      },
    ];
    await tick();
    expect(sent.some((path) => path.startsWith("GET /notifications?"))).toBe(true);
    expect(sent.some((path) => path.includes(`/issues/${PULL}/comments`))).toBe(true);
    expect(sent.some((path) => path.includes(`/pulls/${PULL}/reviews`))).toBe(true);
    expect(sent.some((path) => path.includes(`/pulls/${PULL}/comments`))).toBe(true);
    expect(served()).toHaveLength(1);
    const wake = served()[0] ?? "";
    expect(wake).toContain(`id comment:${MAINTAINER}`);
    expect(wake).toContain(`id review:${REVIEW}`);
    expect(wake).toContain(`id line:${LINE}`);
    expect(wake).toContain(`id comment:${BOT}`);
    expect(wake).toContain(`on pull request ${REPO}#${PULL}`);
    expect(wake).not.toContain(`comment:${OLD}`);
    expect(wake).not.toContain(`comment:${OWN}`);
    expect(wake).toContain(`id comment:${STORY}`);
    expect(wake).not.toContain(`review:${SHELL}`);
    github.comments.push(comment(LATE, "reviewer", "One more, in the same second"));
    await tick();
    expect(served()).toHaveLength(1);
    expect(served()[0]).toContain(`id comment:${LATE}`);
    expect(served()[0]).toContain(`id comment:${MAINTAINER}`);
    await tick();
    expect(served()).toHaveLength(1);
  });

  it("uses submission time for lines written before the rule started", async () => {
    const { github, tick, served, rule } = await setup();
    rule();
    await tick();
    github.notifications = [thread()];
    github.comments = [comment(MAINTAINER, "reviewer", "Before the review was submitted")];
    await tick();
    const submitted = "2026-12-29T14:33:00Z";
    github.notifications = [thread(submitted)];
    github.reviews = [
      { ...comment(SHELL, "reviewer", ""), state: "COMMENTED", submitted_at: submitted },
    ];
    github.lines = [
      {
        ...comment(LINE, "reviewer", "Drafted before the other comment", "2026-12-29T14:29:00Z"),
        pull_request_review_id: SHELL,
      },
    ];
    await tick();
    expect(served()[0]).toContain(`id line:${LINE}`);
    expect(served()[0]).toContain(`at ${submitted}`);
    expect(served()[0]).not.toContain(`review:${SHELL}`);
  });

  it("delivers a late notification from another participating thread once", async () => {
    const { github, sent, tick, served, rule, restart } = await setup();
    rule();
    await tick();
    github.notifications = [thread("2026-12-29T14:32:40Z")];
    github.comments = [comment(BOT, "github-actions[bot]", "CI passed", "2026-12-29T14:32:30Z")];
    await tick();
    restart();
    github.notifications.push(thread("2026-12-29T14:32:15Z", 8, "Issue"));
    github.other = [comment(LATE, "reviewer", "Earlier question", "2026-12-29T14:32:07Z")];
    await tick();
    await tick();
    expect(served()).toHaveLength(1);
    expect((served()[0] ?? "").match(new RegExp(`id comment:${LATE}`, "g")) ?? []).toHaveLength(1);
    const paths = sent.filter((path) => path.startsWith("GET /notifications?"));
    expect(new Set(paths).size).toBe(1);
  });

  it("waits for GitHub's notification poll interval", async () => {
    const { github, sent, tick, rule } = await setup();
    github.pollSeconds = 180;
    rule();
    await tick();
    await tick();
    const notifications = () => sent.filter((path) => path.startsWith("GET /notifications?"));
    expect(notifications()).toHaveLength(1);
    await tick();
    await tick();
    expect(notifications()).toHaveLength(1);
    await tick();
    expect(notifications()).toHaveLength(2);
  });

  it("lets a look start a moment before GitHub's 60-second poll interval", async () => {
    const { github, sent, tick, rule } = await setup();
    github.pollSeconds = 60;
    rule();
    await tick();
    await tick();
    const notifications = () => sent.filter((path) => path.startsWith("GET /notifications?"));
    expect(notifications()).toHaveLength(1);
    await tick(59_500);
    expect(notifications()).toHaveLength(2);
  });

  it("follows a repository that moved and names the comment at its new address", async () => {
    const { github, tick, served, rule, scheduler } = await setup();
    github.moved = true;
    const record = rule({ repository: OLD_REPO });
    await tick();
    github.notifications = [thread()];
    github.comments = [comment(MAINTAINER, "reviewer", "Please fix these four things")];
    await tick();
    expect(served()).toHaveLength(1);
    expect(served()[0]).toContain(`id comment:${MAINTAINER}`);
    expect(served()[0]).toContain(`on pull request ${REPO}#${PULL}`);
    expect(served()[0]).not.toContain(OLD_REPO);
    expect(scheduler.lookingFails(scheduler.rule(record.id))).toBeUndefined();
  });

  it("retries a missed thread without holding the others or retrying forever", async () => {
    const { github, sent, tick, served, rule } = await setup();
    rule();
    await tick();
    github.notifications = [thread(WHEN, 8, "Issue"), thread()];
    github.comments = [comment(MAINTAINER, "reviewer", "Please fix these four things")];
    await tick();
    expect(served()[0]).toContain(`id comment:${MAINTAINER}`);
    const attempts = () => sent.filter((path) => path.includes("/issues/8/comments")).length;
    github.notifications = [thread("2026-12-29T14:44:00Z")];
    github.comments.push(comment(LATE, "reviewer", "Still going", "2026-12-29T14:44:00Z"));
    await tick();
    expect(served()[0]).toContain(`id comment:${LATE}`);
    expect(attempts()).toBe(2);
    for (let minute = 0; minute < 8; minute++) await tick();
    expect(attempts()).toBe(10);
    await tick();
    await tick();
    expect(attempts()).toBe(10);
  });

  it("keeps trying a missed thread after an hour with no look", async () => {
    const { github, tick, skip, served, rule } = await setup();
    rule();
    await tick();
    github.notifications = [thread(WHEN, 8, "Issue")];
    await tick();
    expect(served()).toEqual([]);
    skip(60 * 60_000);
    github.notifications = [];
    github.other = [comment(LATE, "reviewer", "Still waiting after an hour", WHEN)];
    await tick();
    expect(served()).toHaveLength(1);
    expect((served()[0] ?? "").match(new RegExp(`id comment:${LATE}`, "g")) ?? []).toHaveLength(1);
    await tick();
    expect(served()).toHaveLength(1);
  });

  it("does not tell an edited comment, or move the cursor for it", async () => {
    const { github, tick, served, rule, scheduler } = await setup();
    const record = rule();
    await tick();
    const placed = scheduler.rule(record.id)?.cursor;
    github.notifications = [thread()];
    github.comments = [
      {
        ...comment(OLD, "reviewer", "Edited after the rule started", "2026-12-29T14:00:00Z"),
        updated_at: WHEN,
      },
    ];
    github.reviews = [
      {
        ...comment(REVIEW, "reviewer", "Dismissed"),
        state: "DISMISSED",
        submitted_at: "2026-12-29T14:00:00Z",
        updated_at: WHEN,
        html_url: page(REVIEW, "pullrequestreview"),
      },
    ];
    await tick();
    expect(served()).toEqual([]);
    expect(scheduler.rule(record.id)?.cursor).toBe(placed);
  });

  it("keeps its place when GitHub asks the look to wait", async () => {
    const { github, tick, served, rule, scheduler } = await setup();
    const record = rule();
    await tick();
    const placed = scheduler.rule(record.id)?.cursor;
    github.limitedPull = 8;
    github.notifications = [thread("2026-12-29T14:40:00Z", 8), thread()];
    github.comments = [comment(MAINTAINER, "reviewer", "Please fix these four things")];
    await tick();
    expect(served()).toEqual([]);
    expect(scheduler.rule(record.id)?.cursor).toBe(placed);
  });
});
