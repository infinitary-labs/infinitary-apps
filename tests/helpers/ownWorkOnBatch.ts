import { expect } from "vitest";
import { type OwnWorkFacts, ownWorkOf } from "../../src/core/batches/ownWork";
import type { BatchChange } from "../../src/shared/batches";
import type { OwnWork } from "../../src/shared/ownWork";
import { run } from "./combineHost";

/**
 * A waiting change's own work as git reads it (src/core/batches/lineWork.test.ts), for a
 * stand-in with no repository: on the batch version named, or on the branch work goes into.
 */
export function ownWorkAt(
  { taskId, head }: Pick<BatchChange, "taskId" | "head">,
  on?: OwnWork["on"],
): OwnWork {
  return {
    head,
    base: on?.head ?? "b".repeat(40),
    commit: `0wn${head.slice(3)}`,
    ...(on ? { on: { head: on.head, members: on.members } } : {}),
    under: (on?.members ?? []).filter((member) => member.taskId !== taskId),
  };
}

/** A change as a combine gives it back: with the own work it read, on `base` where that is named. */
export const withWork = <T extends BatchChange>(change: T, base?: string) => ({
  ...change,
  work: expect.objectContaining({ head: change.head, ...(base ? { base } : {}) }),
});

/** A change's own work read by the app's own reading, against the host's default branch now. */
export async function ownWorkIn(
  repoDir: string,
  { taskId, head }: Pick<BatchChange, "taskId" | "head">,
  facts: Partial<OwnWorkFacts> = {},
): Promise<OwnWork> {
  run(repoDir, "fetch", "--quiet", "origin", "+refs/heads/*:refs/remotes/origin/*");
  const main = run(repoDir, "rev-parse", "origin/main");
  const read = await ownWorkOf({
    ...{ repoDir, taskId, head, main, versions: [], stands: () => false },
    ...facts,
  });
  if (read.untold) throw new Error(`its own work is untold: ${read.untold.why}`);
  return read.work;
}
