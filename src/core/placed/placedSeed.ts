import { access, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { HERE } from "@shared/deviceNames";
import {
  PLACED_COPY_CHUNK_BYTES,
  type WorkOrderRequest,
  type WorkOrderResponse,
} from "@shared/work";
import { crewmatePlacedDir } from "../paths";
import { bundleRef, commitOf } from "../workspace/bundles";
import { landingBranch } from "../workspace/localLand";
import type { PlacedCopiesOptions } from "./placedCopies";

/** A branch that moved while it was sent is sent again as it then stands, this many times in all. */
const SEED_ATTEMPTS = 3;

type SeedOrder = WorkOrderRequest<"inf:working-copy:seed">[0];
type SeedAsk = (order: SeedOrder) => Promise<WorkOrderResponse<"inf:working-copy:seed">>;

/**
 * Sends this Mac's default workspace to that computer, or with `repoId`
 * the project kept on this Mac alone, or with `clone` too this Mac's branch
 * of a project that computer clones, as a bundle of only the commits it
 * lacks, and answers the commit it now holds for the task to start from
 * (`inf:working-copy:seed`). A project's commit is the branch a local merge
 * lands in here (`landingBranch`), so the task's work merges back where it
 * started. Throws, naming that computer, when it does not arrive whole.
 */
export async function seedProject(
  options: Pick<
    PlacedCopiesOptions,
    "deviceName" | "projectName" | "homeRepo" | "folderMissing" | "workingBranch" | "paths"
  >,
  deviceId: string,
  taskId: string,
  repoId: string | undefined,
  ask: SeedAsk,
  clone?: { origin: string; account?: string },
): Promise<string> {
  const name = options.deviceName(deviceId);
  // i18n-exempt: error text the first mate words for the captain, as the seed's others.
  const what = repoId ? (options.projectName(repoId) ?? "the project") : `${HERE.this}'s workspace`;
  try {
    const repoDir = await options.homeRepo(repoId ?? null);
    if (
      repoId &&
      repoDir &&
      !(await access(repoDir).then(
        () => true,
        () => false,
      ))
    )
      throw new Error(
        options.folderMissing?.(repoId, taskId) ?? `The project's folder ${repoDir} is missing.`,
      );
    const branch =
      repoId && repoDir
        ? await landingBranch(repoDir, options.workingBranch?.(repoId, taskId))
        : undefined;
    if (repoId && !branch) throw new Error(`${what} has no branch to start from.`);
    const ref = branch ? `refs/heads/${branch}` : "HEAD";
    const project = !(repoId && branch)
      ? {}
      : clone
        ? { clone: { ...clone, branch } }
        : { project: { local: repoId, branch } };
    for (let attempt = 1; ; attempt++) {
      const sha = repoDir ? await commitOf(repoDir, ref) : null;
      if (!repoDir || !sha) throw new Error(`${HERE.This} has no workspace to send.`);
      try {
        await sendSeed({
          repoDir,
          ref,
          order: { task: taskId, sha, ...project },
          file: join(crewmatePlacedDir(options.paths, taskId), "seed.bundle"),
          // i18n-exempt: error text the first mate words for the captain, as the seed's others.
          what: repoId ? what : "The workspace",
          ask,
        });
        return sha;
      } catch (caught) {
        // A merge here moves the branch while that computer answers, which takes
        // as long as cloning the project; only the version it stands at can be bundled.
        if (attempt >= SEED_ATTEMPTS || (await commitOf(repoDir, ref)) === sha) throw caught;
      }
    }
  } catch (caught) {
    throw new Error(
      `${name} could not take ${what}: ${caught instanceof Error ? caught.message : String(caught)}`,
      { cause: caught },
    );
  }
}

/**
 * Sends `ref` of `repoDir` at `sha` to a computer that runs work as a bundle
 * of only the commits it lacks, in pieces, through `ask`
 * (`inf:working-copy:seed`), and resolves once it holds the commit. `file`
 * is where the bundle is made; it is removed whatever happens. Throws with
 * `what` named when the bundle cannot be made or does not arrive whole.
 */
async function sendSeed(input: {
  repoDir: string;
  ref: string;
  order: Omit<SeedOrder, "piece">;
  file: string;
  what: string;
  ask: SeedAsk;
}): Promise<void> {
  const { repoDir, ref, order, file, what, ask } = input;
  const asked = await ask(order);
  if (asked.outcome === "have") return;
  try {
    const made = await bundleRef(repoDir, ref, asked.have ?? [], file);
    if (!made.bundle || made.sha !== order.sha) throw new Error(`${what} could not be bundled.`);
    const bytes = Buffer.alloc(PLACED_COPY_CHUNK_BYTES);
    const handle = await open(file, "r");
    try {
      let offset = 0;
      while (offset < made.bundle.size) {
        const { bytesRead: read } = await handle.read(bytes, 0, bytes.length, offset);
        if (read === 0) throw new Error("The bundle changed while it was being sent.");
        const sent = await ask({
          ...order,
          piece: {
            size: made.bundle.size,
            sha256: made.bundle.sha256,
            offset,
            data: bytes.subarray(0, read).toString("base64"),
          },
        });
        offset += read;
        if (sent.outcome === "ready") return;
      }
    } finally {
      await handle.close();
    }
    throw new Error(`${what} did not arrive whole.`);
  } finally {
    await rm(file, { force: true });
  }
}
