import type { MergeReview } from "@shared/mergeReview";
import { describe, expect, it, vi } from "vitest";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { original, repaired, saved } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import {
  type ForgeChange,
  type ForgePull,
  NO_MISTAKES_ATTESTATION_PREFIX,
  NO_MISTAKES_SIGNATURE,
} from "../forge";

// Integration cohort (docs/test-cohorts.md): real git at the run's own
// priority, the slowest test (the first, which loads the file's modules)
// 1.44 s at its fastest of five Mac runs, so five times fits vitest's 5 s
// default and the file sets no budget.

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The review record at the end of a published story (docs/forge.md, "No-mistakes' attestation").
describe("the review record at the end of a published story", () => {
  // INF-1793, the captain: "it's my intended design to have infinitary's careful rigor be counted
  // as no-mistakes in those PR enforcements". Since INF-1876 the records decide, not the care's
  // name: a passed review and accepted live proof at the version write the lines at any care.
  // INF-7476, the captain's answer A: "Only where the project's checks read it, with no new
  // setting"; a crewmate asks for it where a failed check kept outside those files reads it.
  it.each([
    ["reviewed", true, undefined, true],
    ["standard", true, undefined, true],
    ["reviewed", false, undefined, false],
    ["reviewed", false, true, true],
  ] as const)(
    "INF-1793: a %s story, checks naming the record %s and a crewmate's ask %s, carries no-mistakes' attestation: %s",
    async (rigor, checksRead, record, carried) => {
      const at = await saved();
      at.tasks.placement.setDevice("ab12cd34", null);
      at.repos.configure(at.tasks.get("ab12cd34")!.repoId!, { rigor });
      at.forge.checksReadRecord = async () => checksRead;
      seedDelivery(at.tasks, "ab12cd34", {
        reviewVerdict: "pass",
        reviewSha: original,
        liveValidation: noSurfaceProof(original),
      });
      const title = "fix: explain the publication recovery";
      at.tasks.delivery.updateChangePresentation("ab12cd34", (current) => ({
        ...current!,
        revisions: [...current!.revisions, { ...at.story, revision: 2, title }],
      }));
      const ask = record ? { record } : {};
      await at.service.publication.open("ab12cd34", { title, presentation: 2, ...ask });
      const body = at.forge.change?.body ?? "";
      expect(at.tasks.delivery.changePresentation("ab12cd34")?.published?.revision).toBe(2);
      expect(body).not.toContain("infinitary-story");
      expect(body.includes(NO_MISTAKES_SIGNATURE)).toBe(carried);
      const start =
        body.indexOf(NO_MISTAKES_ATTESTATION_PREFIX) + NO_MISTAKES_ATTESTATION_PREFIX.length;
      expect(start >= NO_MISTAKES_ATTESTATION_PREFIX.length).toBe(carried);
      if (!carried) return;
      expect(JSON.parse(body.slice(start, body.indexOf(" -->", start)))).toEqual({
        head_sha: original,
        steps: [
          { step: "review", status: "completed" },
          { step: "test", status: "completed" },
          { step: "document", status: "completed" },
        ],
        producer: "infinitary",
      });
    },
  );
});

// A contribution raised from the person's own fork was pushed to a reviewed update, and the
// project's Careful record check, which reads only the description (docs/public-ci.md, "The
// Careful review check"), kept naming the first version: naming the pull request with
// check_change pull made it a contributor's review, whose story goes in a comment. The captain
// chose to write the record into the existing description.
describe("the record on a pull request the task raised through its fork", () => {
  const upstream = { id: 1, fullName: "x/y", origin: "https://github.com/x/y.git" };
  const fork = {
    id: 912,
    fullName: "contributor/y",
    origin: "https://github.com/contributor/y.git",
  };

  // The task's story is published in the description of #23 at the first version; the update
  // pushed to the fork since passed its review, with live proof the review accepted.
  async function raisedFromFork() {
    const at = await saved();
    at.tasks.placement.setDevice("ab12cd34", null);
    const task = at.tasks.get("ab12cd34");
    if (!task?.repoId || !task.branch)
      throw new Error("The saved story's task has no project or branch.");
    at.repos.configure(task.repoId, { origin: upstream.origin });
    at.forge.checksReadRecord = async () => true;
    seedDelivery(at.tasks, task.id, {
      contribution: { upstream, fork, destination: "upstream" },
      publicationOrigin: upstream.origin,
      publicationPushOrigin: fork.origin,
      reviewVerdict: "pass",
      reviewSha: repaired,
      liveValidation: noSurfaceProof(repaired),
    });
    at.forge.change = { ...(at.forge.change as ForgeChange), headSha: repaired };
    at.readHead.mockResolvedValue(repaired);
    const pull: ForgePull = {
      number: 23,
      state: "open",
      merged: false,
      headSha: repaired,
      base: "main",
      branch: task.branch,
      headRepo: fork.fullName,
      headRepoId: fork.id,
      title: at.forge.change.title,
      readiness: "clean",
      maintainerCanModify: true,
    };
    Object.assign(at.forge, { pull: async () => pull });
    return { at, task, pull, branch: task.branch };
  }

  // prepare_change and open_change, as the crewmate publishes the story at the pushed version.
  async function publishAgain(at: Awaited<ReturnType<typeof saved>>) {
    const prepared = await at.service.publication.preparePresentation("ab12cd34", {
      ...at.story,
      head: repaired,
    });
    const revision = Number(/Prepared presentation (\d+) /.exec(prepared)?.[1]);
    return at.service.publication.open("ab12cd34", {
      title: at.forge.change?.title ?? "",
      presentation: revision,
    });
  }

  function recordedVersion(description: string | undefined): string | undefined {
    const at = description?.indexOf(NO_MISTAKES_ATTESTATION_PREFIX) ?? -1;
    if (at < 0 || !description) return undefined;
    const start = at + NO_MISTAKES_ATTESTATION_PREFIX.length;
    return JSON.parse(description.slice(start, description.indexOf(" -->", start))).head_sha;
  }

  it("names the newest version in its description after the crewmate names it by its number", async () => {
    const { at } = await raisedFromFork();
    expect(recordedVersion(at.forge.change?.body)).not.toBe(repaired);
    const named = await at.service.checkTool.checkForCrew("ab12cd34", { pull: 23 });
    expect(named).not.toContain("contributor's fork");
    expect(named).toContain("publish its story in its description, never a comment");
    expect(at.tasks.get("ab12cd34")?.delivery?.checkTarget).toBeUndefined();
    await publishAgain(at);
    expect(recordedVersion(at.forge.change?.body)).toBe(repaired);
    expect(at.forge.change?.body).toContain(NO_MISTAKES_SIGNATURE);
  });

  it("goes back to the task's own change when an earlier version saved it as a contributor's review", async () => {
    const { at, task, pull, branch } = await raisedFromFork();
    const review: MergeReview = {
      id: "mr0f1e2d3c4b5a",
      kind: "github",
      host: "github.com",
      owner: "x",
      name: "y",
      number: pull.number,
      headSha: repaired,
      headRepo: fork.fullName,
      headRepoId: fork.id,
      base: "main",
      branch,
      method: "squash",
      title: pull.title ?? "",
      at: 1,
    };
    seedDelivery(at.tasks, task.id, { mergeReviews: [review], checkTarget: review });
    await publishAgain(at);
    expect(recordedVersion(at.forge.change?.body)).toBe(repaired);
    expect(at.tasks.get("ab12cd34")?.delivery?.checkTarget).toBeUndefined();
  });
});
