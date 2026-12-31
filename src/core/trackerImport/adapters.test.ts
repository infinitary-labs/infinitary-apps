import { describe, expect, it } from "vitest";
import {
  buildPreview,
  type GetCall,
  type GraphqlRead,
  githubProjectsReader,
  type HttpAnswer,
  jiraReader,
  linearReader,
  traverse,
} from "./index";

// Intent: GitHub issue #3375 - one import over Linear, Jira Cloud and GitHub Projects, read-only, exhausting
// every page, with no write back, and INA-17's findings: malformed or partly unreadable answers are
// incomplete (never clear), Jira reads board and sprint issues from the supported routes with page tokens and
// classifies links by configured type, and GitHub reads a saved view's own items.
// The answers below are shaped like each service's documented REST and GraphQL answers.

const lin = (id: string, type = "started") => ({
  id,
  identifier: id.toUpperCase(),
  title: `T ${id}`,
  url: `https://linear.app/x/${id}`,
  state: { type },
});
const page = (nodes: unknown[], next?: string) => ({
  nodes,
  pageInfo: next ? { hasNextPage: true, endCursor: next } : { hasNextPage: false },
});
const project = (...issues: unknown[]) => ({ data: { project: { issues: page(issues) } } });
const relations = (inverseRelations: unknown) => ({
  data: { issue: { updatedAt: "t1", inverseRelations } },
});

describe("the Linear reader", () => {
  it("reads blocks relations across pages with queries alone, scoped to its workspace", async () => {
    const queries: string[] = [];
    const read: GraphqlRead = async (query, variables) => {
      queries.push(query);
      if (query.includes("project(")) return project(lin("a"));
      if (variables.id !== "a") return relations(page([]));
      return variables.after === null
        ? relations(
            page(
              [
                { type: "blocks", issue: lin("b") },
                { type: "related", issue: lin("r") },
              ],
              "p2",
            ),
          )
        : relations(page([{ type: "blocks", issue: lin("c", "completed") }]));
    };
    const reader = linearReader(read, { kind: "project", id: "p" }, "acme");
    const graph = await traverse(reader);
    expect(reader.instance).toBe("acme");
    expect(graph.nodes.get("a")?.blockedBy).toEqual(["b", "c"]);
    expect(graph.nodes.get("c")?.issue.done).toBe(true);
    expect(graph.nodes.has("r")).toBe(false);
    for (const q of queries) expect(q.trimStart().startsWith("query")).toBe(true);
    expect(queries.join(" ")).not.toMatch(/mutation/i);
  });

  it("keeps readable blockers and marks the branch incomplete for an unknown relation type", async () => {
    const read: GraphqlRead = async (query) =>
      query.includes("project(")
        ? project(lin("a"))
        : relations(
            page([
              { type: "blocks", issue: lin("b") },
              { type: "gated", issue: lin("z") },
            ]),
          );
    const preview = buildPreview(
      await traverse(linearReader(read, { kind: "project", id: "p" }, "acme")),
    );
    expect(preview.nodes.find((n) => n.id === "a")?.incomplete?.reason).toBe("unsupported-link");
    expect(preview.nodes.some((n) => n.id === "b")).toBe(true);
    expect(preview.nodes.find((n) => n.id === "a")?.standing).toBe("held");
  });

  it("does not read an answer with no relations, a missing page cursor or a blocker with no id as complete", async () => {
    const answers: unknown[] = [
      { data: { issue: { updatedAt: "t" } } },
      relations({ nodes: [], pageInfo: { hasNextPage: true } }),
      relations(page([{ type: "blocks", issue: { identifier: "NOID" } }])),
    ];
    for (const answer of answers) {
      const read: GraphqlRead = async (query) =>
        query.includes("project(") ? project(lin("a")) : (answer as never);
      const preview = buildPreview(
        await traverse(linearReader(read, { kind: "project", id: "p" }, "acme")),
      );
      expect(preview.nodes.find((n) => n.id === "a")?.standing).toBe("held");
    }
  });

  it("reads a forbidden issue as access denied and a failed selection as unreadable", async () => {
    const forbidden: GraphqlRead = async (query) =>
      query.includes("project(")
        ? project(lin("a"))
        : { errors: [{ message: "no", extensions: { type: "forbidden" } }] };
    const preview = buildPreview(
      await traverse(linearReader(forbidden, { kind: "project", id: "p" }, "acme")),
    );
    expect(preview.incomplete[0]?.reason).toBe("access-denied");
    const missing: GraphqlRead = async () => ({ data: { project: null } });
    await expect(
      traverse(linearReader(missing, { kind: "project", id: "p" }, "acme")),
    ).rejects.toMatchObject({
      name: "SelectionUnreadable",
    });
  });
});

const jiraIssue = (key: string, category = "indeterminate", links?: unknown[]) => ({
  id: `id-${key}`,
  key,
  fields: {
    summary: `S ${key}`,
    status: { statusCategory: { key: category } },
    updated: "u1",
    ...(links ? { issuelinks: links } : {}),
  },
});
const LINK_TYPES = {
  issueLinkTypes: [
    { id: "1", name: "Blocks", inward: "is blocked by", outward: "blocks" },
    { id: "2", name: "Relates", inward: "relates to", outward: "relates to" },
    { id: "3", name: "Needs", inward: "needs", outward: "is needed by" },
  ],
};
const link = (typeId: string, side: "inwardIssue" | "outwardIssue", key: string) => ({
  type: { id: typeId },
  [side]: jiraIssue(key),
});
const SITE = { site: "acme.atlassian.net" };

describe("the Jira reader", () => {
  function jira(
    paths: string[],
    issues: Record<string, unknown[] | undefined>,
    select: (path: string) => unknown,
  ): GetCall {
    return async (path): Promise<HttpAnswer> => {
      paths.push(path);
      if (path.startsWith("/rest/api/3/issueLinkType")) return { status: 200, body: LINK_TYPES };
      if (path.startsWith("/rest/api/3/issue/")) {
        const key = path.split("/").pop()?.split("?")[0] as string;
        return {
          status: 200,
          body: jiraIssue(key.replace("id-", ""), "indeterminate", issues[key.replace("id-", "")]),
        };
      }
      return { status: 200, body: select(path) };
    };
  }

  it("pages a saved filter and reads only the blocked-by side of configured blocking links, with GET alone", async () => {
    const paths: string[] = [];
    const get = jira(
      paths,
      {
        "P-1": [
          link("1", "inwardIssue", "P-9"),
          link("1", "outwardIssue", "P-7"),
          link("2", "inwardIssue", "P-8"),
        ],
        "P-2": [],
        "P-9": [],
      },
      (path) =>
        path.includes("nextPageToken=t2")
          ? { issues: [jiraIssue("P-2")] }
          : { issues: [jiraIssue("P-1")], nextPageToken: "t2" },
    );
    const reader = jiraReader(get, { kind: "jql", jql: "filter = 10" }, SITE);
    const graph = await traverse(reader);
    expect(reader.instance).toBe("acme.atlassian.net");
    expect(graph.selection).toEqual(["id-P-1", "id-P-2"]);
    expect(graph.nodes.get("id-P-1")?.blockedBy).toEqual(["id-P-9"]);
    expect(paths.every((p) => p.startsWith("/rest/"))).toBe(true);
  });

  it("marks a link type that is neither blocking nor ignored as an incomplete branch, and honors a configured one", async () => {
    const run = async (options: object) => {
      const get = jira([], { "P-1": [link("3", "outwardIssue", "P-5")], "P-5": [] }, () => ({
        issues: [jiraIssue("P-1")],
      }));
      return buildPreview(
        await traverse(jiraReader(get, { kind: "jql", jql: "x" }, { ...SITE, ...options })),
      );
    };
    expect((await run({})).nodes.find((n) => n.key === "P-1")?.incomplete?.reason).toBe(
      "unsupported-link",
    );
    const configured = await run({ blocking: { "3": "outward" } });
    expect(configured.nodes.find((n) => n.key === "P-1")).toMatchObject({ standing: "waiting" });
    const ignored = await run({ ignore: ["3"] });
    expect(ignored.nodes.find((n) => n.key === "P-1")?.standing).toBe("runnable");
  });

  it("reads a board and a sprint from the supported routes, page token by page token", async () => {
    for (const kind of ["board", "sprint"] as const) {
      const paths: string[] = [];
      const get = jira(paths, { "P-1": [], "P-2": [] }, (path) =>
        path.includes("nextPageToken=tok")
          ? { issues: [jiraIssue("P-2")], isLast: true }
          : { issues: [jiraIssue("P-1")], nextPageToken: "tok", isLast: false },
      );
      const graph = await traverse(jiraReader(get, { kind, id: "42" }, SITE));
      expect(graph.selection).toEqual(["id-P-1", "id-P-2"]);
      expect(paths.some((p) => p.startsWith(`/rest/software/1.0/${kind}/42/issue`))).toBe(true);
      expect(paths.some((p) => p.includes("/rest/agile/"))).toBe(false);
    }
  });

  it("refuses a selection page that says more follow without a token, and marks an issue with no links field incomplete", async () => {
    const noToken = jira([], {}, () => ({ issues: [jiraIssue("P-1")], isLast: false }));
    await expect(
      traverse(jiraReader(noToken, { kind: "board", id: "1" }, SITE)),
    ).rejects.toMatchObject({
      name: "SelectionUnreadable",
    });
    const get: GetCall = async (path) =>
      path.startsWith("/rest/api/3/issueLinkType")
        ? { status: 200, body: LINK_TYPES }
        : path.startsWith("/rest/api/3/issue/")
          ? { status: 200, body: { id: "id-P-1", key: "P-1", fields: { summary: "s" } } }
          : { status: 200, body: { issues: [jiraIssue("P-1")] } };
    const preview = buildPreview(await traverse(jiraReader(get, { kind: "jql", jql: "x" }, SITE)));
    expect(preview.nodes[0]?.standing).toBe("held");
  });

  it("marks a 403 on an issue's links access denied and a refused search unreadable", async () => {
    const denied: GetCall = async (path) =>
      path.startsWith("/rest/api/3/issueLinkType")
        ? { status: 200, body: LINK_TYPES }
        : path.includes("/search/jql")
          ? { status: 200, body: { issues: [jiraIssue("P-1")] } }
          : { status: 403, body: {} };
    expect(
      buildPreview(await traverse(jiraReader(denied, { kind: "jql", jql: "x" }, SITE)))
        .incomplete[0]?.reason,
    ).toBe("access-denied");
    await expect(
      traverse(
        jiraReader(async () => ({ status: 401, body: {} }), { kind: "board", id: "3" }, SITE),
      ),
    ).rejects.toMatchObject({ name: "SelectionUnreadable" });
  });
});

const ghIssue = (n: number, repo = "o/r", state = "open") => ({
  id: 9000 + n,
  number: n,
  title: `Issue ${n}`,
  state,
  html_url: `https://github.com/${repo}/issues/${n}`,
  url: `https://api.github.com/repos/${repo}/issues/${n}`,
  repository_url: `https://api.github.com/repos/${repo}`,
});

describe("the GitHub Projects reader", () => {
  const project = { owner: "acme", ownerKind: "orgs", project: 7 } as const;

  it("follows Link pages of project items and of blocked_by, GET only", async () => {
    const paths: string[] = [];
    const get: GetCall = async (path) => {
      paths.push(path);
      if (path.startsWith("/orgs/acme/projectsV2/7/items"))
        return {
          status: 200,
          body: [
            { content_type: "Issue", content: ghIssue(1) },
            { content_type: "DraftIssue", content: { id: 1, title: "draft" } },
            { content_type: "PullRequest", content: ghIssue(8) },
          ],
        };
      if (path.includes("/issues/1/dependencies/blocked_by") && !path.includes("page=2"))
        return {
          status: 200,
          body: [ghIssue(2, "o/other")],
          next: "/repos/o/r/issues/1/dependencies/blocked_by?per_page=100&page=2",
        };
      if (path.includes("page=2")) return { status: 200, body: [ghIssue(3, "o/r", "closed")] };
      return { status: 200, body: [] };
    };
    const reader = githubProjectsReader(get, project);
    const graph = await traverse(reader);
    expect(reader.instance).toBe("github.com");
    expect(graph.selection).toEqual(["9001"]);
    expect(graph.nodes.get("9001")?.blockedBy).toEqual(["9002", "9003"]);
    expect(graph.nodes.get("9003")?.issue.done).toBe(true);
    expect(graph.nodes.get("9002")?.issue.key).toBe("o/other#2");
  });

  it("reads a saved view's own items, not the whole project's", async () => {
    const paths: string[] = [];
    const get: GetCall = async (path) => {
      paths.push(path);
      return {
        status: 200,
        body: path.includes("/views/3/items")
          ? [{ content_type: "Issue", content: ghIssue(5) }]
          : [{ content_type: "Issue", content: ghIssue(6) }],
      };
    };
    const graph = await traverse(githubProjectsReader(get, { ...project, view: 3 }));
    expect(graph.selection).toEqual(["9005"]);
    expect(paths[0]).toBe("/orgs/acme/projectsV2/7/views/3/items?per_page=100");
  });

  it("does not read a non-list answer or a blocker with no stable id as complete", async () => {
    const answers: unknown[] = [{ message: "odd" }, [{ ...ghIssue(2), id: undefined }]];
    for (const body of answers) {
      const get: GetCall = async (path) =>
        path.includes("/projectsV2/")
          ? { status: 200, body: [{ content_type: "Issue", content: ghIssue(1) }] }
          : { status: 200, body };
      const preview = buildPreview(await traverse(githubProjectsReader(get, project)));
      expect(preview.nodes.find((n) => n.id === "9001")?.standing).toBe("held");
    }
  });

  it("refuses an Issue item with no content and an unknown item kind, never skipping them as drafts", async () => {
    for (const item of [{ content_type: "Issue", content: null }, { content: ghIssue(1) }]) {
      const reader = githubProjectsReader(async () => ({ status: 200, body: [item] }), project);
      await expect(traverse(reader)).rejects.toMatchObject({ name: "SelectionUnreadable" });
    }
  });

  it("says a private project needs the Projects opt-in when GitHub refuses", async () => {
    const reader = githubProjectsReader(async () => ({ status: 404, body: {} }), project);
    await expect(reader.select()).rejects.toThrow(/opt-in to read Projects data/);
    await expect(traverse(reader)).rejects.toMatchObject({ name: "SelectionUnreadable" });
  });
});
