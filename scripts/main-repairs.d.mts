/** A repair main made of its own tests, which an outside version must hold before its checks start. */
export type MainRepair = { readonly commit: string; readonly landed: string; readonly what: string };
/** The one list of them. */
export const MAIN_REPAIRS: readonly MainRepair[];
/** The first repair a version lacks, by the newest run of each of its workflows, or null. */
export function repairLacked(
  runs: readonly { created_at?: string; conclusion?: string | null }[],
  now?: number,
): MainRepair | null;
