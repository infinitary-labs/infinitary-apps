import { describe, expect, it } from "vitest";
import type { TaskRecord } from "../storage/taskRecords";
import type { RepoRegistry } from "../workspace/repoRegistry";
import { placeOf, placeOfReview } from "./settleWords";

// The task's project is on GitHub; the explicitly reviewed request is on gitlab.com.
const githubRepos = {
  get: () => ({ host: { kind: "github", name: "github.com" } }),
} as unknown as RepoRegistry;
const record = { repoId: "r1" } as unknown as TaskRecord;

describe("placeOfReview", () => {
  it("names the reviewed request's own host, not the task project's", () => {
    expect(placeOf(githubRepos, record)).toBe("GitHub");
    expect(placeOfReview(githubRepos, record, { kind: "gitlab", host: "gitlab.com" })).toBe(
      "GitLab",
    );
  });

  it("names the task project's host when no request is reviewed", () => {
    expect(placeOfReview(githubRepos, record, undefined)).toBe("GitHub");
  });
});
