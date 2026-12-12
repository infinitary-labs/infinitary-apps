import { describe, expect, it } from "vitest";
import { GitLabForge } from "../src/core/forge/providers/gitlab/gitlabForge";
import { fakeCrewTimersEachTest } from "./helpers/crewHarness";
import { approved } from "./helpers/crewHarnessGit";
import { seedDelivery } from "./helpers/taskDelivery";

fakeCrewTimersEachTest();

// Intent: the captain's "Use one guarded rebase path": the branch update may reach only the
// approved project's own service. The route check reads the origin a real saved approval
// carries from the task's saved publication address, port included.
describe("a saved GitLab approval's publication route", () => {
  const saved = "https://gitlab.com/group/sub/r.git";
  it.each([
    ["gitlab.com", true],
    ["gitlab.com:443", true],
    ["gitlab.com:8443", false],
  ])("an address on %s is the project's own: %s", async (service, own) => {
    const h = await approved({ kind: "gitlab" });
    seedDelivery(h.tasks, h.taskId, { publicationOrigin: saved });
    h.supervisor.cardActions.act(h.card.id, "merge");
    const target = h.authorization()?.target;
    if (!target) throw new Error("Missing the approval's target");
    expect(target.origin).toBe(saved);
    expect(
      GitLabForge.prototype.holdsRemote.call(
        { host: target.host },
        `https://${service}/group/sub/r.git`,
        target,
      ),
    ).toBe(own);
    await h.supervisor.disposeAll();
  });
});
