import { describe, expect, it } from "vitest";
import { ShareGitHub } from "./shareGitHub";

/** GitHub's own answer for GET /repos/{owner}/{name}: `permissions` is the signed-in account's rights. */
const answering = (row: Record<string, unknown>) =>
  new ShareGitHub({
    call: async () => ({
      status: 200,
      requestId: null,
      rateLimit: null,
      retryAfterSeconds: null,
      link: null,
      body: JSON.stringify(row),
    }),
  });

const repo = (permissions?: Record<string, boolean>) => ({
  id: 41,
  full_name: "octo-org/panels",
  name: "panels",
  private: true,
  default_branch: "main",
  owner: { id: 7, login: "octo-org" },
  ...(permissions ? { permissions } : {}),
});

describe("repository", () => {
  it("says whether the signed-in account can push, as GitHub's permissions say", async () => {
    const canPush = async (permissions?: Record<string, boolean>) =>
      (await answering(repo(permissions)).repository("octo-org/panels"))?.canPush;
    expect(await canPush({ admin: false, push: true, pull: true })).toBe(true);
    expect(await canPush({ admin: false, push: false, pull: true })).toBe(false);
    expect(await canPush(undefined)).toBe(false);
  });
});

describe("writableRepositories", () => {
  it("keeps the repositories the signed-in account can push to and drops the rest", async () => {
    const rows = [
      { ...repo({ push: true }), full_name: "octo-org/panels", private: true },
      { ...repo({ push: false }), full_name: "octo-org/theirs", private: false },
      { ...repo(), full_name: "octo-org/unknown" },
    ];
    expect(await answering(rows as never).writableRepositories()).toEqual([
      { fullName: "octo-org/panels", private: true },
    ]);
  });
});
