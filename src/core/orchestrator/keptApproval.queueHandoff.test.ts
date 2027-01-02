import { describe, expect, it } from "vitest";
import { queueHandoff } from "./keptApproval";

// Intent: INA-3's review of the GitLab train offer: a version the merge train already held was
// never handed over by the app, so the approval keeps it as observed and its later merge is an
// outside one (docs/project-files.md, "Which text runs").
describe("what a kept approval keeps of the host's merge queue", () => {
  const head = "a".repeat(40);

  it("keeps a handoff for a version the app put in the queue", () => {
    expect(queueHandoff(undefined, "host-queue", head, false, 500)).toEqual({ head, at: 500 });
  });

  it("keeps a version the queue already held as observed, not handed over", () => {
    expect(queueHandoff(undefined, "host-queue", head, true, 500)).toEqual({
      head,
      at: 500,
      observed: true,
    });
  });

  it("leaves an earlier handoff of the same version as it stood, held or not", () => {
    const earlier = { head, at: 100 };
    expect(queueHandoff(earlier, "host-queue", head, true, 500)).toBe(earlier);
    expect(queueHandoff(earlier, "host-queue", head, false, 500)).toBe(earlier);
  });

  it("hands a removed version over again when the app puts it back", () => {
    expect(queueHandoff({ head, at: 100, removed: 200 }, "host-queue", head, false, 500)).toEqual({
      head,
      at: 500,
    });
  });

  it("marks the removal of a handed version once", () => {
    expect(queueHandoff({ head, at: 100 }, "host-removed", head, false, 300)).toEqual({
      head,
      at: 100,
      removed: 300,
    });
    expect(queueHandoff({ head, at: 100, removed: 200 }, "host-removed", head, false, 300)).toEqual(
      { head, at: 100, removed: 200 },
    );
  });
});
