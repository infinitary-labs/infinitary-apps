import { expect, it } from "vitest";
import { sendMerge } from "../../sendMerge";
import { GitLabForge } from "./gitlabForge";

// Intent: on a project with merge trains, a kept merge never merges directly a request its train
// holds or put a pipeline on, and a request the train holds at the approved head is left as it is.
// The exception the user kept: a version with no pipeline of its own, which GitLab's train refuses,
// still merges directly when no car holds the request. A batch, not crossed here, does too.
// Crossed: no car and each car status GitLab documents, the eight newest pipelines below, and the
// request at the approved head or moved past it.
const HEAD = "a".repeat(40);
const MOVED = "b".repeat(40);
const MADE = "d".repeat(40);
const AHEAD = "e".repeat(40);

const CARS = [
  { status: null, held: false },
  { status: "idle", held: true },
  { status: "fresh", held: true },
  { status: "stale", held: true },
  { status: "merging", held: true },
  { status: "merged", held: false },
  { status: "skip_merged", held: false },
];

/** `direct`: whether the kept exception applies to it, once no car holds the request. */
const PIPELINES = [
  { name: "none", pipeline: null, parents: [], direct: true },
  {
    name: "a branch's, on another commit",
    pipeline: { sha: MADE, ref: "refs/heads/fm/task-1" },
    parents: [AHEAD],
    direct: true,
  },
  {
    name: "the request's, on the head",
    pipeline: { sha: HEAD, ref: "refs/merge-requests/4/head" },
    parents: [AHEAD],
    direct: false,
  },
  {
    name: "merged results of the head",
    pipeline: { sha: MADE, ref: "refs/merge-requests/4/merge" },
    parents: [AHEAD, HEAD],
    direct: false,
  },
  {
    name: "merged results of another head",
    pipeline: { sha: MADE, ref: "refs/merge-requests/4/merge" },
    parents: [AHEAD, MOVED],
    direct: true,
  },
  {
    name: "the train's, rebased onto the car ahead",
    pipeline: { sha: MADE, ref: "refs/merge-requests/4/train" },
    parents: [AHEAD],
    direct: false,
  },
  {
    name: "the train's, merging the head",
    pipeline: { sha: MADE, ref: "refs/merge-requests/4/train" },
    parents: [AHEAD, HEAD],
    direct: false,
  },
  {
    name: "another request's train's",
    pipeline: { sha: MADE, ref: "refs/merge-requests/5/train" },
    parents: [AHEAD],
    direct: true,
  },
];

const CASES = CARS.flatMap((car) =>
  PIPELINES.flatMap((shape) => [HEAD, MOVED].map((now) => ({ car, shape, now }))),
);

async function keptMerge({ car, shape, now }: (typeof CASES)[number]) {
  const sent: string[] = [];
  const forge = new GitLabForge(
    { kind: "gitlab", host: "gitlab.com", owner: "group", name: "app", dir: "/r" },
    {
      token: async () => "glpat-disposable-test-key",
      apiBaseUrl: "https://gitlab.com/api/v4",
      onSignInRejected: () => {},
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const method = init?.method ?? "GET";
        const request = {
          iid: 4,
          state: "opened",
          sha: now,
          squash: true,
          head_pipeline: shape.pipeline,
        };
        if (method !== "GET") {
          sent.push(method === "POST" ? "add" : "direct merge");
          const { sha } = JSON.parse(String(init?.body)) as { sha: string };
          if (sha !== now || (method === "POST" && car.held))
            return new Response(null, { status: 409 });
          return method === "POST"
            ? Response.json([{ id: 31, status: "idle" }], { status: 201 })
            : Response.json({ ...request, state: "merged", merge_commit_sha: MADE });
        }
        if (path.endsWith("/merge_trains/merge_requests/4"))
          return car.status === null
            ? new Response(null, { status: 404 })
            : Response.json({ id: 31, status: car.status });
        if (path.endsWith("/merge_requests/4")) return Response.json(request);
        if (path.includes("/repository/commits/"))
          return Response.json({ id: MADE, parent_ids: shape.parents });
        return Response.json({ merge_trains_enabled: true });
      },
    },
  );
  const change = { number: 4, url: null, branch: "fm/task-1", headSha: HEAD, title: "fix: it" };
  const outcome = await sendMerge(forge, change, HEAD, "squash", { prepare: () => () => {} });
  return { outcome: outcome.kind, sent };
}

function expected({ car, shape, now }: (typeof CASES)[number]) {
  if (car.held && now === HEAD) return { outcome: "queued", sent: [] };
  const direct = shape.direct && !car.held;
  const taken = direct ? "merged" : "queued";
  return { outcome: now === HEAD ? taken : "refused", sent: [direct ? "direct merge" : "add"] };
}

it("keeps a kept merge on the train for every car, newest pipeline and head", async () => {
  const wrong: unknown[] = [];
  for (const one of CASES) {
    const got = await keptMerge(one);
    const want = expected(one);
    if (JSON.stringify(got) !== JSON.stringify(want))
      wrong.push({ car: one.car.status, pipeline: one.shape.name, moved: one.now !== HEAD, got });
  }
  expect(CASES).toHaveLength(112);
  expect(wrong).toEqual([]);
});
