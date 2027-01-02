import { describe, expect, it, vi } from "vitest";
import { reviewOnAnotherHost } from "../../../tests/helpers/reviewOnAnotherHost";
import { deliveringFromAnotherBranch } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

// Integration cohort (docs/test-cohorts.md): the same real-git walk as
// changePublication.mergedStory.test.ts, so the file takes its priority.
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: a merge card warns, before the approval, that a host's merge train writes the merge or
// squash commit from the project's templates and sends no saved commit subject or body, without
// holding the merge.
describe("the saved-story merge card on a project that may merge through a merge train", () => {
  const SAID =
    "merges this project through a merge train, which writes the merge or squash commit from";
  const MAYBE =
    "merges this project through a merge train, it writes the merge or squash commit from";

  /** The body `completionPresentation` hands the card, read from the story the walk published. */
  async function cardBody(trains: (() => Promise<boolean>) | undefined) {
    const { at, story } = await deliveringFromAnotherBranch();
    Object.assign(at.forge, { place: "GitLab", ...(trains ? { mergesOnTrain: trains } : {}) });
    const walk = await at.service.mergeCard.walk("ab12cd34", story);
    if (!walk.ready) throw new Error("The fixture needs a ready card.");
    const shown = await at.service.publication.completionPresentation(
      "ab12cd34",
      walk.ready.revision,
    );
    return shown.body;
  }

  it("opens the card with the warning, naming the forge's own display name (a stand-in whose name differs from the project origin's), when the train is on", async () => {
    const body = await cardBody(async () => true);
    expect(body.startsWith("<p>")).toBe(true);
    expect(body).toContain(`GitLab ${SAID}`);
    expect(body).toContain("A commit subject and body saved for this change are not sent.");
  });

  it("says it conditionally when the setting cannot be read, since the click reads it again", async () => {
    const body = await cardBody(async () => {
      throw new Error("offline");
    });
    expect(body).toContain(`If GitLab ${MAYBE}`);
    expect(body).not.toContain(SAID);
  });

  it.each([
    ["the train is off", async () => false],
    ["the host has no trains", undefined],
  ])("adds nothing where %s", async (_name, trains) => {
    const body = await cardBody(trains);
    expect(body).not.toContain("merge train");
  });

  // An explicit review has no saved story, so its line is read from the reviewed request's host.
  describe("for an explicit review (the stand-in forge carries the display name; the fixture is not a second project)", () => {
    const review = {
      id: "mr-1",
      kind: "github" as const,
      host: "github.com",
      owner: "x",
      name: "y",
      number: 23,
      headSha: "4f2a9c1d7e3b8a6f5c0d2e9b1a7c4f3e8d6b2a10",
      base: "main",
      branch: "release",
      method: "squash" as const,
      title: "chore: release",
      at: 1,
    };

    async function line(trains: (() => Promise<boolean>) | undefined, id = "mr-1") {
      const { at } = await deliveringFromAnotherBranch();
      Object.assign(at.forge, { place: "GitLab", ...(trains ? { mergesOnTrain: trains } : {}) });
      seedDelivery(at.tasks, "ab12cd34", { mergeReviews: [review] });
      return at.service.publication.reviewTrainWords("ab12cd34", id);
    }

    it("says it where the train is on, and conditionally where the setting cannot be read", async () => {
      expect(await line(async () => true)).toContain(`GitLab ${SAID}`);
      expect(
        await line(async () => {
          throw new Error("offline");
        }),
      ).toContain(`If GitLab ${MAYBE}`);
    });

    it.each([
      ["the train is off", async () => false],
      ["the host has no trains", undefined],
    ])("says nothing where %s", async (_name, trains) => {
      expect(await line(trains)).toBe("");
    });

    // Intent: a maintainer's review - the card's line follows the rule the click follows, which
    // reads the exact version (a head with no pipeline merges directly and sends its words).
    it("asks about the reviewed request's own version, and says nothing where the train would not take it", async () => {
      const trains = vi.fn(async () => false);
      expect(await line(trains)).toBe("");
      expect(trains).toHaveBeenCalledWith({ number: review.number, headSha: review.headSha });
    });

    it("says nothing for a review the task does not hold", async () => {
      expect(await line(async () => true, "mr-9")).toBe("");
    });
  });

  // Intent: the line names the forge that merges the reviewed request, which is another project's
  // forge when the task's project is on a different host (the captain chose a warning about the
  // host actually doing the merge).
  describe("for a review in a project on another host than the task's", () => {
    it("names the other project's forge, not the task project's", async () => {
      const { at, reviewId } = reviewOnAnotherHost();
      const line = await at.service.publication.reviewTrainWords("ab12cd34", reviewId);
      expect(line).toContain("GitLab merges this project through a merge train");
      expect(line).not.toContain("GitHub");
    });
  });
});
