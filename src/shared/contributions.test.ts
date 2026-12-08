import { describe, expect, it } from "vitest";
import { type ContributionRoute, isOwnContribution } from "./contributions";

type Pull = Parameters<typeof isOwnContribution>[1];

// The captain chose to write the Careful record into the description of the pull request a task
// raised from its own fork; a contributor's pull request keeps its description untouched and gets
// its story in a comment (docs/forge.md, "Contributing through an owned fork" and "A requested
// merge"). Only the route's own fork, on the task's own branch, is the task's own change.
describe("isOwnContribution", () => {
  const branch = "inf/fix-held-start-notice-0320";
  const route: ContributionRoute = {
    upstream: { id: 1, fullName: "owner/app", origin: "https://github.com/owner/app.git" },
    fork: {
      id: 912,
      fullName: "contributor/app",
      origin: "https://github.com/contributor/app.git",
    },
    destination: "upstream",
  };
  const pull: Pull = { kind: "github", branch, headRepo: "contributor/app", headRepoId: 912 };

  it("takes the pull request from the route's fork on the task's branch as the task's own", () => {
    expect(isOwnContribution(route, pull, branch)).toBe(true);
  });

  it("keeps a stranger's fork as a contributor's, even on a branch of the same name", () => {
    expect(
      isOwnContribution(route, { ...pull, headRepo: "stranger/app", headRepoId: 4401 }, branch),
    ).toBe(false);
  });

  it("matches the fork by the host's id, so a fork renamed since is still the task's own", () => {
    expect(isOwnContribution(route, { ...pull, headRepo: "contributor/app-renamed" }, branch)).toBe(
      true,
    );
    expect(isOwnContribution(route, { ...pull, headRepoId: 4401 }, branch)).toBe(false);
  });

  it("matches by name where the host names no id, folding case only where the host does", () => {
    const named: Pull = { kind: "github", branch, headRepo: "Contributor/App" };
    expect(isOwnContribution(route, named, branch)).toBe(true);
    expect(isOwnContribution(route, { ...named, kind: "gitlab" }, branch)).toBe(false);
    expect(
      isOwnContribution(route, { ...named, headRepo: "contributor/app", kind: "gitlab" }, branch),
    ).toBe(true);
  });

  it("takes nothing as its own on another branch, or without a route to the original project", () => {
    expect(isOwnContribution(route, { ...pull, branch: "inf/another-change-41aa" }, branch)).toBe(
      false,
    );
    expect(isOwnContribution(route, pull, null)).toBe(false);
    expect(isOwnContribution({ ...route, destination: "fork" }, pull, branch)).toBe(false);
    expect(isOwnContribution({ ...route, destination: null }, pull, branch)).toBe(false);
    expect(isOwnContribution(undefined, pull, branch)).toBe(false);
  });
});
