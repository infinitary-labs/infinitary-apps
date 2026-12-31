import { describe, expect, it } from "vitest";
import { ACTIONS } from "./actions";

/**
 * The first mate's `project-account` line (`project-account.md`): it names a
 * project and an account key, or null for any account, and its trail line says
 * which of the two the project now has.
 */
const line = ACTIONS["project-account"];
const expand = (path: string) => path;
const parsed = (value: unknown) => line.value.parse(value) as Record<string, unknown>;

describe("the first mate's project-account line", () => {
  it("sends the project and the account key, or null to take it back", () => {
    expect(
      line.toRequest(parsed({ projectId: "proj-p", account: "acct_b@mini" }), undefined, expand),
    ).toEqual(["proj-p", "acct_b@mini"]);
    expect(
      line.toRequest(parsed({ projectId: "proj-p", account: null }), undefined, expand),
    ).toEqual(["proj-p", null]);
  });

  it("refuses an empty account, which would be no account and not the default", () => {
    expect(line.value.safeParse({ projectId: "proj-p", account: "" }).success).toBe(false);
  });

  it("words the trail by what the project may use now", () => {
    expect(line.done({ id: "proj-p", account: "acct_b", was: null })).toBe(
      "Project proj-p uses only acct_b",
    );
    expect(line.done({ id: "proj-p", account: null, was: "acct_b" })).toBe(
      "Project proj-p may use any account its Use on allows",
    );
  });
});
