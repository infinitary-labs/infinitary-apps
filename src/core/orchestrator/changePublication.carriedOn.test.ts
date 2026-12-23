import { tmpdir } from "node:os";
import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
import { readRecord } from "../../../scripts/careful-review-check.mjs";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { original, repaired, saved } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgeChange } from "../forge";
import { seedTask } from "../tasks/seedTask";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, as the saved story's arrangement (tests/helpers/savedStory.ts) sets
// the task's project up. The slowest test (the first, which loads the file's
// modules) took 0.67 s on a Mac, so vitest's 5 s default fits and the file
// sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const BRANCH = "fm/task-ab12cd34";
const ABOVE = "Closes #12.";
const BELOW = "Thanks to everyone who tried the first version.";

/**
 * The goal of this change: a task that carries on another task's open pull
 * request at the Careful level publishes its saved story there, so the
 * project's Careful record names the version its own review passed. The
 * task that opened pull request #23 published its story there and was then
 * dropped; another task, handed its work, checked out the same branch and
 * pushed a later commit.
 */
async function carriedOn(relation: "replaced-by" | "related") {
  // The branch the continuing task's working copy has checked out.
  const checkout = { branch: BRANCH, head: repaired };
  const at = await saved("github", async () => ({ ...checkout }));
  const earlier = at.tasks.get("ab12cd34");
  if (!earlier?.repoId) throw new Error("the saved story's task has a project");
  at.repos.configure(earlier.repoId, { origin: "https://github.com/x/y.git", rigor: "reviewed" });
  const region = at.forge.change?.body ?? "";
  at.forge.change = {
    ...(at.forge.change as ForgeChange),
    headSha: repaired,
    body: `${ABOVE}\n\n${region}\n\n${BELOW}`,
  };
  // GitHub answers #23 for its own branch alone.
  Object.assign(at.forge, {
    changeFor: async (branch: string) => {
      const change = at.forge.change;
      return change?.branch === branch ? { ...change } : null;
    },
  });
  at.tasks.close("ab12cd34", { status: "dropped", reason: "cancelled", actor: "firstmate" });
  seedTask(at.tasks, {
    id: "c0ffee01",
    title: "Carry on: ship it",
    prompt: "work",
    repoId: earlier.repoId,
    repoDir: earlier.repoDir,
    worktreeDir: tmpdir(),
    branch: "fm/task-c0ffee01",
    deviceId: "sleeping-work-computer",
    status: "running",
  });
  at.tasks.graph.link("ab12cd34", "c0ffee01", relation, "firstmate");
  seedDelivery(at.tasks, "c0ffee01", {
    reviewVerdict: "pass",
    reviewSha: repaired,
    reviewRisk: "low",
    liveValidation: noSurfaceProof(repaired),
  });
  at.forge.checksReadRecord = async () => true;
  at.bringBranchHome.mockResolvedValue("");
  at.readHead.mockResolvedValue(repaired);
  const story = {
    ...at.story,
    version: 2 as const,
    taskId: "c0ffee01",
    head: repaired,
    title: "feat: share the story",
    validationRows: [],
    checked: [{ check: "Read the saved publication", result: "It names the story." }],
  };
  return { at, region, story, checkout };
}

describe("a task carrying on a closed task's open pull request", () => {
  it("publishes its story in the closed task's place, keeping the words around it, with the Careful record of its own version", async () => {
    const { at, region, story } = await carriedOn("replaced-by");
    // The closed task published revision 1, so this task's first story is revision 2.
    expect(await at.service.publication.preparePresentation("c0ffee01", story)).toContain(
      `Prepared presentation 2 for ${repaired}.`,
    );
    const said = await at.service.publication.open("c0ffee01", {
      title: story.title,
      presentation: 2,
    });
    expect(said).toContain("pull request #23");
    const published = at.tasks.delivery.changePresentation("c0ffee01", BRANCH)?.published;
    expect(published).toMatchObject({ revision: 2, head: repaired, number: 23 });
    const body = at.forge.change?.body ?? "";
    expect(body).toBe(`${ABOVE}\n\n${published?.region}\n\n${BELOW}`);
    expect(body).not.toContain(region);
    // The app set the closed task's title, so the story's title replaces it.
    expect(at.forge.change?.title).toBe(story.title);
    expect(readRecord(body, repaired)).toEqual({
      ok: true,
      live: { verdict: "no-surface", live: 0, total: 0 },
    });
    expect(readRecord(body, original)).toMatchObject({ ok: false, problem: "another version" });
  });

  it("keeps the refusal for a task that was not handed that work", async () => {
    const { at, region, story } = await carriedOn("related");
    expect(await at.service.publication.preparePresentation("c0ffee01", story)).toContain(
      "This pull request predates saved stories and will not be rewritten into one.",
    );
    expect(at.tasks.delivery.changePresentation("c0ffee01", BRANCH)).toBeUndefined();
    expect(at.forge.change?.body).toBe(`${ABOVE}\n\n${region}\n\n${BELOW}`);
  });

  it("points open_change at the pull request's branch when the story was prepared on the task's own", async () => {
    const { at, region, story, checkout } = await carriedOn("replaced-by");
    checkout.branch = "fm/task-c0ffee01";
    expect(await at.service.publication.preparePresentation("c0ffee01", story)).toContain(
      `Prepared presentation 1 for ${repaired}.`,
    );
    expect(
      await at.service.publication.open("c0ffee01", {
        branch: BRANCH,
        title: story.title,
        presentation: 1,
      }),
    ).toBe(
      `The open #23 carries the story of a closed task this one carries on, so its story goes on from a story prepared on ${BRANCH}. Check out ${BRANCH} (git switch ${BRANCH}; where another working copy holds it, git switch --detach ${BRANCH}) and prepare its story there with prepare_change, then pass that revision.`,
    );
    expect(at.forge.change?.body).toBe(`${ABOVE}\n\n${region}\n\n${BELOW}`);
  });

  it("goes on past the selected request to its story step in show_merge_card", async () => {
    const { at, story } = await carriedOn("replaced-by");
    const selected: MergeReview = {
      id: "mr23",
      kind: "github",
      host: "github.com",
      owner: "x",
      name: "y",
      number: 23,
      headSha: repaired,
      base: "main",
      branch: BRANCH,
      method: "squash",
      title: "fix: ship it",
      at: 2,
    };
    // check_change(pull) made the closed task's pull request this task's current change.
    seedDelivery(at.tasks, "c0ffee01", { mergeReviews: [selected], checkTarget: selected });
    const walk = await at.service.mergeCard.walk("c0ffee01", story);
    expect(walk.stop?.missing ?? "").not.toContain("predates saved stories");
    expect(walk.did).toContain("Prepared story revision 2 at the committed version.");
  });
});
