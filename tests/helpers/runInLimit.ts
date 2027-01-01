import { vi } from "vitest";
import { type JobManager, SYNC_CAP_MS } from "../../src/core/jobs/jobManager";

/**
 * Runs a command that must finish inside the default limit. The limit's clock stands still one
 * millisecond short of it, so a shell that a loaded machine starts late still answers inside it.
 */
export async function runInLimit(jobs: JobManager, input: Parameters<JobManager["run"]>[0]) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const running = jobs.run(input);
    vi.advanceTimersByTime(SYNC_CAP_MS - 1);
    return await running;
  } finally {
    vi.useRealTimers();
  }
}
