import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { seedTask } from "./tasks/seedTask";

// Issue #336's second ask: turning Ask for a base branch before starting
// off in Settings frees the work it held, and the board stops saying it
// waits, though no task changed.
it("redraws a held task's wait on the board once its project stops asking for a base branch", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("dispatcher-base-branch-home-");
  const core = await startCore(fakeHost(userData).host);
  try {
    const { repo } = await core.services.repos.setup({ kind: "init", name: "meter" });
    core.services.repos.configure(repo.id, {
      origin: "https://github.com/meter-co/meter.git",
      delivery: "direct-pr",
    });
    await core.dispatch("inf:repos:configure", [repo.id, { askBaseBranch: true }]);
    seedTask(core.services.tasks, {
      id: "held-for-base",
      title: "Store the meter readings",
      repoId: repo.id,
      shape: { kind: "implement", deliverable: "change" },
      status: "queued",
    });
    const wait = async () =>
      (await core.dispatch("inf:tasks:board", [])).tasks.find((task) => task.id === "held-for-base")
        ?.queueWait?.line;
    // Seeded after the launch's sweep, so no hold note dates it yet.
    expect(await wait()).toBe("Waiting for a base branch choice · start of wait not recorded");
    await core.dispatch("inf:repos:configure", [repo.id, { askBaseBranch: false }]);
    expect(await wait()).not.toContain("base branch");
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 30_000);
