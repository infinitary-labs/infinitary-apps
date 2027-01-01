import { describe, expect, it, vi } from "vitest";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { original, saved } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { type ForgePull, NO_MISTAKES_ATTESTATION_PREFIX, NO_MISTAKES_SIGNATURE } from "../forge";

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

  // Upstream contributions: reading the author's pull by number must not turn publication into a maintainer reply.
  it.each([false, true].flatMap((named) => [false, true].map((withId) => ({ named, withId }))))(
    "updates the upstream description after a fork check (named branch: $named, source ID: $withId)",
    async ({ named, withId }) => {
      const at = await saved();
      const task = at.tasks.get("ab12cd34");
      if (!task?.repoId || !at.forge.change) throw new Error("Missing contribution fixture");
      const origin = "https://github.com/x/y.git";
      at.repos.configure(task.repoId, { origin });
      at.forge.checksReadRecord = async () => true;
      seedDelivery(at.tasks, task.id, {
        reviewVerdict: "pass",
        reviewSha: original,
        liveValidation: noSurfaceProof(original),
        publicationOrigin: origin,
        contribution: {
          destination: "upstream",
          upstream: { id: 1, fullName: "x/y", origin },
          fork: {
            id: 99,
            fullName: "contributor/y",
            origin: "https://github.com/contributor/y.git",
          },
        },
      });
      at.bringBranchHome.mockResolvedValue("");
      at.readHead.mockResolvedValue(original);
      const pull: ForgePull = {
        ...at.forge.change,
        url: at.forge.change.url ?? undefined,
        number: 23,
        base: "main",
        state: "open",
        merged: false,
        readiness: "clean",
        headRepo: "contributor/y",
        ...(withId ? { headRepoId: 99 } : {}),
      };
      const call = vi.fn(async () => {
        throw new Error("Unexpected review comment API call");
      });
      Object.assign(at.forge, { pull: async () => pull, api: { call } });
      const checked = await at.service.checkTool.checkForCrew(task.id, { pull: pull.number });
      expect(checked).toContain("Merge review mr");
      const story = {
        ...at.story,
        title: "fix: ship it",
        revision: 2,
        after: ["The updated description keeps the author's explanation."],
      };
      at.tasks.delivery.updateChangePresentation(task.id, (ledger) => {
        if (!ledger?.published)
          throw new Error("The numbered check lost the published description");
        return { ...ledger, revisions: [...ledger.revisions, story] };
      });
      const input = {
        title: story.title,
        presentation: story.revision,
        ...(named ? { branch: pull.branch } : {}),
      };
      const current = at.forge.change;
      at.forge.change = { ...current, number: 24 };
      expect(await at.service.publication.open(task.id, input)).toContain(
        "No replacement will be opened",
      );
      expect(at.update).not.toHaveBeenCalled();
      at.forge.change = current;
      const opened = await at.service.publication.open(task.id, input);
      expect(at.update, opened).toHaveBeenCalledTimes(1);
      expect(at.forge.change.body).toContain(
        "The updated description keeps the author's explanation",
      );
      expect(at.forge.change.body).not.toContain("Recovery is deliberate");
      expect(at.forge.change.body).toContain(NO_MISTAKES_ATTESTATION_PREFIX);
      await at.service.checkTool.checkForCrew(task.id, { pull: pull.number });
      expect(
        await at.service.publication.completionPresentation(task.id, story.revision),
      ).toMatchObject({ revision: story.revision });
      expect(call).not.toHaveBeenCalled();
      expect(checked).not.toContain("publish the crew's story in a comment");

      // A numbered check can also select a stranger's fork on the same upstream task.
      const foreign = { ...pull, number: 25, headRepo: "another/y", headRepoId: 100 };
      Object.assign(at.forge, { pull: async () => foreign });
      const warning = await at.service.checkTool.checkForCrew(task.id, { pull: foreign.number });
      expect(warning).toContain("Read its code before running it");
      expect(warning).not.toContain("publish the crew's story in a comment");
    },
  );
});
