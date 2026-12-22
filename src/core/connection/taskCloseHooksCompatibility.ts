import type { HooksView } from "@shared/hooks";
import { contractChange, listsChange } from "./contractChanges";

export const TASK_CLOSE_HOOKS = contractChange("task-close-hooks");
export function taskCloseHooksFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (channel !== "inf:settings:hooks:get" && channel !== "inf:settings:hooks:change") return value;
  if (listsChange(changes, TASK_CLOSE_HOOKS) || !value) return value;
  const view = value as HooksView;
  return {
    ...view,
    rows: view.rows.filter((row) => row.hook.event !== "TaskCompleted"),
    written: view.written.filter((hook) => hook.event !== "TaskCompleted"),
  };
}
