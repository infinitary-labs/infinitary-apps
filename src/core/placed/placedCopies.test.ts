import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withoutSignIn } from "@shared/forge";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlacedCopies, type PlacedCopiesOptions } from "./placedCopies";

/**
 * The address a computer that runs work clones a project from
 * (docs/helper.md, "Its working copies"): the project's origin, never with a
 * sign-in someone wrote into it, which would cross to the other Mac.
 */
describe("the origin a computer that runs work clones from", () => {
  it("takes a name or password out of a web address", () => {
    expect(withoutSignIn("https://sam:ghp_secret@github.com/sam/website.git")).toBe(
      "https://github.com/sam/website.git",
    );
    expect(withoutSignIn("http://token@git.example.com/website.git")).toBe(
      "http://git.example.com/website.git",
    );
  });

  it("leaves every other address as it is", () => {
    for (const origin of [
      "https://github.com/sam/website.git",
      "git@github.com:sam/website.git",
      "ssh://git@git.example.com/website.git",
      "/Volumes/projects/website.git",
    ])
      expect(withoutSignIn(origin)).toBe(origin);
  });
});

describe("bringBranchHome", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makePlacedCopies(ask: ReturnType<typeof vi.fn>): PlacedCopies {
    const repoDir = mkdtempSync(join(tmpdir(), "infinitary-placed-copies-"));
    dirs.push(repoDir);
    return new PlacedCopies({
      tasks: {
        get: () => ({ id: "t-1", deviceId: "dev-1", branch: "fm/task-1", repoId: "repo-1" }),
        timeline: () => [],
        placement: { recordHomeCopy: vi.fn() },
      } as unknown as PlacedCopiesOptions["tasks"],
      devices: {
        inReach: () => true,
        takesCurrentWork: () => true,
        ask,
      } as unknown as PlacedCopiesOptions["devices"],
      paths: {} as PlacedCopiesOptions["paths"],
      homeRepo: async () => repoDir,
      projects: () => ["repo-1"],
      deviceName: () => "Work Linux",
      projectName: () => "website",
      broadcastEvent: vi.fn(),
      now: () => 0,
      log: vi.fn(),
      closeThere: vi.fn(async () => undefined),
      copyRecordThere: vi.fn(async () => undefined),
    });
  }

  it("tells the user to check out the requested branch when another branch does not arrive", async () => {
    const placed = makePlacedCopies(vi.fn(async () => ({ sha: null })));
    await expect(placed.bringBranchHome("t-1", true, "feature/other")).rejects.toThrow(
      "The source branch did not arrive at its current commit. Check out feature/other in that working copy, then try again.",
    );
  });

  it("tells the user to check out the task branch when it does not arrive", async () => {
    const placed = makePlacedCopies(vi.fn(async () => ({ sha: null })));
    await expect(placed.bringBranchHome("t-1", true)).rejects.toThrow(
      "The source branch did not arrive at its current commit. Check out fm/task-1 in that working copy, then try again.",
    );
  });
});
