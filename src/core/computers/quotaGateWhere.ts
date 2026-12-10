import { poolGateReads, type QuotaGateReads, quotaGateCleared } from "../routing/quotaGate";
import type { RoutingPool } from "../routing/router";

/**
 * Whether a task's quota-reset gate clears on the computer it runs on, null
 * for the home (INF-8661 part 3; INF-11366's plan, part 2; docs/quota.md
 * "Which account serves"): the one rule (`quotaGateCleared`) over what that
 * computer serves the task and read of its allowance - the home's own reads,
 * or a computer's pool built for the task, as routing builds it - with only
 * the accounts whose Use on serves the task's project counted, on every
 * computer alike. A computer whose pool cannot be read keeps the gate.
 */
export function quotaGateWhere(options: {
  /** The home's own reads for one task's gate, its models those an account allowed for the task serves. */
  home: (taskId: string | undefined) => QuotaGateReads;
  /** A computer's pool for the task (`CrewMachines.served`), its Use on applied. */
  pool: (
    deviceId: string,
    taskId: string | undefined,
  ) => Promise<Pick<RoutingPool, "available" | "catalog" | "readings">>;
  /** Whether an account on that computer may serve the task's project (`AccountSelector.allows`). */
  allows: (deviceId: string | null, taskId: string | undefined) => (accountId: string) => boolean;
}): (ref: string, deviceId: string | null, taskId?: string) => Promise<boolean> {
  return async (ref, deviceId, taskId) => {
    const home = options.home(taskId);
    if (deviceId === null)
      return quotaGateCleared(ref, { ...home, allows: options.allows(null, taskId) });
    const pool = await options.pool(deviceId, taskId).catch(() => undefined);
    return pool
      ? quotaGateCleared(ref, poolGateReads(pool, home.slotsOf, options.allows(deviceId, taskId)))
      : false;
  };
}
