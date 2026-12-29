import type { HooksView } from "@shared/hooks";
import { contractChange, listsChange } from "./contractChanges";

/** The hooks before a crewmate finishes (`stop-hooks.md`). */
const STOP_HOOKS = contractChange("stop-hooks");

const HOOKS_VIEWS = new Set(["inf:settings:hooks:get", "inf:settings:hooks:change"]);

/**
 * The Hooks list as a view reads it: one from before `stop-hooks.md` reads a
 * hook's moment as a closed set, so one Stop hook would leave its whole list
 * unreadable there, and it goes without those rows.
 */
export function stopHooksFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (!HOOKS_VIEWS.has(channel) || !value || listsChange(changes, STOP_HOOKS)) return value;
  const view = value as HooksView;
  return {
    ...view,
    rows: view.rows.filter((row) => row.hook.event !== "Stop"),
    written: view.written.filter((hook) => hook.event !== "Stop"),
  } satisfies HooksView;
}
