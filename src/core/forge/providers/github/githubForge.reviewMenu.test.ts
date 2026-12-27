import { describe, expect, it } from "vitest";
import { stub } from "../../../../../tests/helpers/githubForgeStub";

/**
 * The GitHub forge's part in the merge card's Request review menu
 * (docs/forge.md, "Asking for a review from the merge card"), against a local
 * stub of GitHub's API: asking the picked people and who may approve.
 */

const PULL = {
  number: 23,
  html_url: "https://github.com/octo/meter/pull/23",
  title: "fix: correct meter",
  body: "Why",
  head: { sha: "feedbeef", ref: "fm/task-1" },
};

describe("GitHubForge's review menu", () => {
  // The captain's ask: a merge card can request review from picked people (INA-86).
  it("asks the picked reviewers through GitHub's requested_reviewers request, once, after the caller's last look", async () => {
    const { forge, seen } = await stub({
      "GET /repos/octo/meter/pulls/23": () => ({ json: { ...PULL, state: "open" } }),
      "POST /repos/octo/meter/pulls/23/requested_reviewers": (call) => {
        expect(call.body).toEqual({ reviewers: ["johnsonr", "igordayen"] });
        return {
          json: { ...PULL, requested_reviewers: [{ login: "johnsonr" }, { login: "igordayen" }] },
        };
      },
    });
    const change = {
      number: PULL.number,
      url: PULL.html_url,
      branch: PULL.head.ref,
      headSha: PULL.head.sha,
    };
    await expect(
      forge.requestReviewers(change, ["johnsonr"], () => {
        throw new Error("Held before send");
      }),
    ).rejects.toThrow("Held before send");
    expect(seen.filter((call) => call.method === "POST")).toHaveLength(0);
    await expect(
      forge.requestReviewers(change, ["johnsonr", "igordayen"], () => {}),
    ).resolves.toEqual(["johnsonr", "igordayen"]);
  });

  // INA-89: a request is for the version the captain saw, so a head that moved asks no one.
  it("asks no one when the pull request's head moved since the menu was read", async () => {
    const { forge, seen } = await stub({
      "GET /repos/octo/meter/pulls/23": () => ({
        json: { ...PULL, state: "open", head: { ...PULL.head, sha: "0ddba11" } },
      }),
    });
    const change = {
      number: PULL.number,
      url: PULL.html_url,
      branch: PULL.head.ref,
      headSha: PULL.head.sha,
    };
    await expect(forge.requestReviewers(change, ["johnsonr"], () => {})).rejects.toThrow("changed");
    expect(seen.filter((call) => call.method === "POST")).toHaveLength(0);
  });

  it("reads who may approve from GitHub's collaborator permission: write and above able, read cannot, unreadable unknown", async () => {
    const { forge } = await stub({
      "GET /repos/octo/meter/collaborators/maint/permission": () => ({
        json: { permission: "maintain" },
      }),
      "GET /repos/octo/meter/collaborators/reader/permission": () => ({
        json: { permission: "read" },
      }),
      "GET /repos/octo/meter/collaborators/ghost/permission": () => ({
        status: 404,
        json: { message: "Not Found" },
      }),
      "GET /repos/octo/meter/collaborators/broken/permission": () => ({
        status: 500,
        json: { message: "boom" },
      }),
    });
    await expect(forge.reviewerAccess(["maint", "reader", "ghost", "broken"])).resolves.toEqual({
      maint: "able",
      reader: "cannot",
      ghost: "cannot",
      broken: "unknown",
    });
  });

  it("reads who is asked and who opened a ready pull request whatever its merge state", async () => {
    const { forge } = await stub({
      "GET /repos/octo/meter/pulls/23": () => ({
        json: {
          ...PULL,
          state: "open",
          base: { ref: "main" },
          draft: false,
          mergeable: true,
          mergeable_state: "clean",
          user: { login: "alice", id: 11 },
          requested_reviewers: [{ login: "johnsonr" }],
        },
      }),
    });
    await expect(forge.pull(23)).resolves.toMatchObject({
      readiness: "clean",
      author: { id: "11", handle: "alice" },
      requestedReviewers: [{ name: "johnsonr" }],
    });
  });

  // INA-115: an outstanding reviewer must not be asked twice because the review read failed.
  it("keeps GitHub's listed reviewers when the review read of a blocked pull request fails", async () => {
    const { forge } = await stub({
      "GET /repos/octo/meter/pulls/23": () => ({
        json: {
          ...PULL,
          state: "open",
          base: { ref: "main" },
          draft: false,
          mergeable: true,
          mergeable_state: "blocked",
          user: { login: "alice", id: 11 },
          requested_reviewers: [{ login: "johnsonr" }],
        },
      }),
      "POST /graphql": () => ({ status: 502, json: {} }),
    });
    const pull = await forge.pull(23);
    expect(pull.requestedReviewers).toEqual([{ name: "johnsonr" }]);
  });
});
