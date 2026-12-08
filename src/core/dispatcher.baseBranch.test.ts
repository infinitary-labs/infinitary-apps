import { rmSync } from "node:fs";
import * as m from "@shared/i18n/messages.generated";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { seedTask } from "./tasks/seedTask";

/** A booted core with one unstarted task in a pull-request project that asks for a base branch. */
async function withHeldTask(
  body: (held: {
    core: Awaited<ReturnType<typeof startCore>>;
    repoId: string;
    wait: () => Promise<{ line: string; since?: number } | undefined>;
  }) => Promise<void>,
): Promise<void> {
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
        ?.queueWait;
    await body({ core, repoId: repo.id, wait });
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}

// Issue #336's second ask: turning Ask for a base branch before starting
// off in Settings frees the work it held, and the board stops saying it
// waits, though no task changed.
it("redraws a held task's wait on the board once its project stops asking for a base branch", async () => {
  await withHeldTask(async ({ core, repoId, wait }) => {
    // Seeded after the launch's sweep, so no hold note dates it yet.
    expect((await wait())?.line).toBe(
      "Waiting for a base branch choice · start of wait not recorded",
    );
    await core.dispatch("inf:repos:configure", [repoId, { askBaseBranch: false }]);
    expect((await wait())?.line).not.toContain("base branch");
  });
}, 30_000);

// docs/forge.md: Settings turning the ask off ends the hold it held, so a
// hold the setting brings back before any start is dated anew, never from
// the note of the one that ended.
it("dates a hold Settings turns off and on again before any start from its return", async () => {
  await withHeldTask(async ({ core, repoId, wait }) => {
    const start = () =>
      core.services.supervisor.starts.startQueuedNow("held-for-base", {
        audience: "captain",
        direct: true,
      });
    const holdNotes = () =>
      core.services.tasks
        .timeline("held-for-base")
        .filter((event) => event.ref === "base-hold:choice");
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    expect((await wait())?.since).toBe(holdNotes()[0]?.at);
    await core.dispatch("inf:repos:configure", [repoId, { askBaseBranch: false }]);
    await core.dispatch("inf:repos:configure", [repoId, { askBaseBranch: true }]);
    expect(await wait()).toMatchObject({
      line: "Waiting for a base branch choice · start of wait not recorded",
    });
    expect((await wait())?.since).toBeUndefined();
    expect(holdNotes()).toHaveLength(1);
    expect(await start()).toBe(m.taskBaseBranchHoldStart());
    const notes = holdNotes();
    expect(notes).toHaveLength(2);
    expect((await wait())?.since).toBe(notes[1]?.at);
  });
}, 30_000);
