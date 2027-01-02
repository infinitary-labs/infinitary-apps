import type {
  DecisionAnswer,
  DecisionCaller,
  DecisionQuestion,
  DecisionState,
} from "@shared/decisions";
import type { DecisionUseId } from "@shared/decisionUses";

/**
 * The decision models a call's own question reaches, and the one deadline
 * and switch check its answer counts under (`screenInsideJob`,
 * `judgeDirection`; docs/integrations.md).
 */

export type InsideJobModels = {
  decide(
    caller: DecisionCaller & { use: DecisionUseId },
    state: DecisionState,
    questions: Record<string, DecisionQuestion>,
    signal: AbortSignal,
  ): Promise<Record<string, DecisionAnswer>>;
  allowsUse(id: DecisionUseId): boolean;
  /** Changes whenever a use's switch is set, so an answer to a question asked before a switch-off and back on is ignored. */
  switchMark(): number;
};

/** Whether the use is on and its switch untouched since this was made, each time it is read. */
export function switchStays(models: InsideJobModels, use: DecisionUseId): () => boolean {
  const mark = models.switchMark();
  return () => models.allowsUse(use) && models.switchMark() === mark;
}

/** Ask one question, or undefined once its answer no longer counts. */
export type Decide = (
  state: DecisionState,
  questions: Record<string, DecisionQuestion>,
) => Promise<Record<string, DecisionAnswer> | undefined>;

/**
 * Run `read` with questions asked under one deadline together. An answer
 * counts only before the deadline and while `stays` holds; a failed, late or
 * outdated one is undefined, and the models' signal aborts. Never throws
 * for a model's failure.
 */
export async function decideInTime<T>(
  models: InsideJobModels,
  caller: DecisionCaller & { use: DecisionUseId },
  stays: () => boolean,
  deadlineMs: number,
  read: (decide: Decide) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, deadlineMs);
  });
  const counts = () => !controller.signal.aborted && stays();
  try {
    return await read(async (state, questions) => {
      if (!counts()) return undefined;
      const answers = await Promise.race([
        Promise.resolve()
          .then(() => models.decide(caller, state, questions, controller.signal))
          .catch(() => undefined),
        expired,
      ]);
      return counts() ? answers : undefined;
    });
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
