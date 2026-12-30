/**
 * Bitbucket Cloud's REST API as the pull request watches meet it: pull
 * requests, their build statuses, merge checks, commits and branches, in the
 * shapes Bitbucket publishes. Pull requests name their commits by a 12
 * character id, no answer names a limit, and a call past `limit` in any
 * 60 minutes is a 429 with no Retry-After, as outside request #3575 met it.
 */
const HOUR_MS = 60 * 60_000;

export const CLOUD_API = "https://api.bitbucket.test/2.0";
export const CLOUD_PROJECT = "field-team/field-notes";

export type CloudPull = {
  id: number;
  branch: string;
  head: string;
  state: "OPEN" | "MERGED" | "DECLINED";
  checks: "INPROGRESS" | "SUCCESSFUL" | "FAILED";
  conflicts?: boolean;
};

export type CloudCall = { at: number; method: string; path: string; status: number };

export class BitbucketCloud {
  readonly pulls: CloudPull[] = [];
  readonly calls: CloudCall[] = [];
  /** The branch work goes into. */
  main = { head: "e".repeat(40), checks: "INPROGRESS" as CloudPull["checks"] };
  /** Calls answered in any 60 minutes before the next is refused. */
  limit = Number.POSITIVE_INFINITY;
  /** Until this time every call is refused, as when other programs spent the limit. */
  spentUntil = 0;
  /** The next merge is the call past the limit: it and every call for this long are refused. */
  spentAtMergeMs = 0;

  constructor(private readonly now: () => number) {}

  pull(id: number, over: Partial<CloudPull> = {}): CloudPull {
    const pull: CloudPull = {
      id,
      branch: `inf/notes-${id}`,
      head: `${id}`.padEnd(40, "a"),
      state: "OPEN",
      checks: "INPROGRESS",
      ...over,
    };
    this.pulls.push(pull);
    return pull;
  }

  /** The calls made since `from`, an index into `calls`, without their queries. */
  since(from: number): string[] {
    return this.calls.slice(from).map(({ method, path }) => `${method} ${path.split("?")[0]}`);
  }

  answered(from: number, to: number): number {
    return this.calls.filter(({ at, status }) => at >= from && at < to && status !== 429).length;
  }

  refused(from = 0, to = Number.POSITIVE_INFINITY): CloudCall[] {
    return this.calls.filter(({ at, status }) => at >= from && at < to && status === 429);
  }

  readonly fetch = (async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(CLOUD_API)) return Response.json({}, { status: 404 });
    const at = this.now();
    const method = init?.method ?? "GET";
    const path = url.slice(CLOUD_API.length);
    if (this.spentAtMergeMs > 0 && method === "POST" && path.endsWith("/merge")) {
      this.spentUntil = at + this.spentAtMergeMs;
      this.spentAtMergeMs = 0;
    }
    const spent = at < this.spentUntil || this.answered(at - HOUR_MS + 1, at + 1) >= this.limit;
    const response = spent
      ? Response.json(
          {
            type: "error",
            error: { message: "Rate limit for this resource has been exceeded" },
          },
          { status: 429 },
        )
      : this.answer(method, decodeURIComponent(path));
    this.calls.push({ at, method, path: decodeURIComponent(path), status: response.status });
    return response;
  }) as typeof fetch;

  private answer(method: string, path: string): Response {
    const [route = "", query = ""] = path.split("?");
    if (route === "/user")
      return Response.json({ nickname: "octo", uuid: "{5f1c2a3b-0000-4000-8000-000000000001}" });
    const project = `/repositories/${CLOUD_PROJECT}`;
    if (!route.startsWith(project)) return Response.json({ type: "error" }, { status: 404 });
    const rest = route.slice(project.length);
    if (rest === "")
      return Response.json({ full_name: CLOUD_PROJECT, mainbranch: { name: "main" } });
    const branch = /^\/refs\/branches\/(.+)$/.exec(rest)?.[1];
    if (branch) {
      const pull = this.pulls.find((item) => item.branch === branch);
      return Response.json({
        target: { hash: branch === "main" ? this.main.head : pull?.head },
        merge_strategies: ["merge_commit", "squash"],
      });
    }
    const [, commit, statuses] = /^\/commit\/([0-9a-f]+)(\/statuses)?$/.exec(rest) ?? [];
    if (commit) {
      const heads = [this.main, ...this.pulls];
      const found = heads.find((item) => item.head.startsWith(commit));
      if (!found) return Response.json({ type: "error" }, { status: 404 });
      return Response.json(
        statuses
          ? { values: [{ key: "unit-tests", name: "unit-tests", state: found.checks }] }
          : { hash: found.head },
      );
    }
    if (rest === "/pullrequests") {
      const named = /source\.branch\.name="([^"]+)"/.exec(query)?.[1];
      return Response.json({
        values: this.pulls
          .filter((item) => item.state === "OPEN" && item.branch === named)
          .map(asJson),
      });
    }
    const [, id, action] = /^\/pullrequests\/(\d+)(\/.+)?$/.exec(rest) ?? [];
    const pull = this.pulls.find((item) => item.id === Number(id));
    if (!pull) return Response.json({ type: "error" }, { status: 404 });
    if (action === "/mergeability/checks")
      return Response.json({
        values: [
          {
            type: "git_mergeability_check",
            ...(pull.conflicts
              ? { status: "FAILED", blocking: true, reason: "conflicts" }
              : { status: "PASSED", blocking: false }),
          },
        ],
      });
    if (method === "POST" && action === "/merge") pull.state = "MERGED";
    return Response.json(asJson(pull));
  }
}

function asJson(pull: CloudPull) {
  return {
    type: "pullrequest",
    id: pull.id,
    title: "feat: keep field notes",
    description: "Field notes, kept beside the map.",
    state: pull.state,
    draft: false,
    source: {
      branch: { name: pull.branch },
      commit: { hash: pull.head.slice(0, 12) },
      repository: { full_name: CLOUD_PROJECT },
    },
    destination: { branch: { name: "main" }, commit: { hash: "eeeeeeeeeeee" } },
    merge_commit: pull.state === "MERGED" ? { hash: pull.head.slice(0, 12) } : null,
    links: { html: { href: `https://bitbucket.org/${CLOUD_PROJECT}/pull-requests/${pull.id}` } },
  };
}
