import { describe, expect, it, vi } from "vitest";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { original, storyFixture } from "../../../tests/helpers/savedStory";

// Issue #4093: "Give open and merge-card a draft choice that holds until the
// person's click, whatever Merges need a review says; have both commands say
// whether the pull request opened ready or as a draft".
describe("show_merge_card with a draft the person asked for", () => {
  const own = "fm/task-ab12cd34";
  const story = storyFixture();

  class Host extends FakeForge {
    attachments = {
      destination: async () => story.destination,
      upload: async (): Promise<{ url: string }> => {
        throw new Error("No upload expected");
      },
    };
    branchHead = async () => original;
    override async openChange(input: Parameters<FakeForge["openChange"]>[0]) {
      const change = await super.openChange(input);
      this.change = { ...change, body: input.body, draft: input.draft === true };
      return this.change;
    }
  }

  async function ending() {
    const forge = new Host();
    forge.opened = { ...forge.opened, headSha: original };
    forge.change = null;
    const at = setup({
      forge,
      checkedOut: async () => ({ branch: own, head: original }),
    });
    await insertDirectPrTask(at.tasks, at.repos, { deviceId: "work-computer" });
    at.repos.configure(at.tasks.get("ab12cd34")?.repoId as string, {
      origin: "https://github.com/x/y.git",
      reviewGate: false,
    });
    at.readHead.mockResolvedValue(original);
    // The work computer's committed version, with no working copy to read it from here.
    vi.spyOn(at.service.publication, "presentationHead").mockResolvedValue(original);
    return {
      ...at,
      forge,
      walk: (draft?: boolean) => at.service.mergeCard.walk("ab12cd34", story, draft),
      again: () => at.service.mergeCard.walk("ab12cd34"),
    };
  }

  it("opens the pull request as a draft with the review switch off, and says so", async () => {
    const { forge, tasks, walk, again } = await ending();
    const shown = await walk(true);
    expect(shown.stop).toBeUndefined();
    expect(forge.drafts).toEqual([true]);
    expect(shown.did.join("\n")).toContain(
      "It opened as a draft; only the captain's merge click marks it ready.",
    );
    expect(tasks.get("ab12cd34")?.delivery).toMatchObject({
      draftAsked: true,
      reviewDraft: { number: 42, draft: true },
    });
    // A later call, which passes neither the story nor the choice, says it too.
    expect((await again()).did).toEqual([
      "It is a draft; only the captain's merge click marks it ready.",
    ]);
  });

  it("says the pull request opened ready without the choice", async () => {
    const { forge, walk } = await ending();
    expect((await walk()).did.join("\n")).toContain("It opened ready for review");
    expect(forge.drafts).toEqual([false]);
  });
});
