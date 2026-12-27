import type { MergeWay } from "@shared/batches";
import {
  type Forge,
  ForgeAllowanceSpent,
  type ForgeChange,
  ForgeError,
  ForgeWriteError,
  isTransientForgeFailure,
  type MergeAnswer,
} from "./forge";

export type MergeSend =
  | { kind: "merged"; answer: MergeAnswer }
  | { kind: "queued" }
  | { kind: "unconfirmed"; message: string; mergeTask?: string; unbound: boolean }
  | { kind: "refused"; cause: unknown; sent: boolean };

type Dispatch = {
  prepare: (sent: () => void) => (() => void) | undefined;
  mergeCommit?: (beforeSend: () => void) => Promise<MergeAnswer>;
  markUnbound?: () => void;
  markUnconfirmed?: () => void;
};

/** The versionless host runs prepare's hook after its last read. A failed
 * confirmation is not evidence that this hook never ran. */
export async function sendMerge(
  forge: Forge,
  change: ForgeChange,
  head: string,
  way: MergeWay | undefined,
  dispatch?: Dispatch,
): Promise<MergeSend> {
  let sent = !dispatch;
  let answer: MergeAnswer | undefined;
  try {
    const markSent = () => {
      sent = true;
    };
    if (dispatch?.mergeCommit) {
      answer = await dispatch.mergeCommit(() => dispatch.prepare(markSent)?.());
    } else {
      const leaving = dispatch?.prepare(markSent);
      answer = leaving
        ? await forge.putIn(change, head, way, leaving)
        : await forge.putIn(change, head, way);
    }
  } catch (cause) {
    if (cause instanceof ForgeError && cause.beforeSend) sent = false;
    const unbound = cause instanceof ForgeWriteError && cause.outcome === "uncertain";
    if (
      sent &&
      (unbound ||
        (forge.mergeNamesNoVersion &&
          isTransientForgeFailure(cause) &&
          !(cause instanceof ForgeAllowanceSpent)))
    ) {
      if (unbound) dispatch?.markUnbound?.();
      return {
        kind: "unconfirmed",
        message: cause instanceof Error ? cause.message : String(cause),
        unbound,
      };
    }
    return { kind: "refused", cause, sent };
  }
  if (answer?.unconfirmed) {
    dispatch?.markUnconfirmed?.();
    return { kind: "unconfirmed", ...answer.unconfirmed, unbound: false };
  }
  return answer?.queued ? { kind: "queued" } : { kind: "merged", answer: answer ?? {} };
}
