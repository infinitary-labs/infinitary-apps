import { type HooksView, isMessageHookEvent } from "@shared/hooks";
import { contractChange, listsChange } from "./contractChanges";

/** The hooks at each message and each opening of a crewmate's conversation (`message-hooks.md`). */
const MESSAGE_HOOKS = contractChange("message-hooks");

const HOOKS_VIEWS = new Set(["inf:settings:hooks:get", "inf:settings:hooks:change"]);

/**
 * The Hooks list as a view reads it: one from before `message-hooks.md`
 * reads an approved or written hook's moment as a closed set, so one such
 * hook would leave its whole list unreadable there, and it goes without
 * those rows.
 */
export function messageHooksFor(
  channel: string,
  value: unknown,
  changes: readonly string[] | null | undefined,
): unknown {
  if (!HOOKS_VIEWS.has(channel) || !value || listsChange(changes, MESSAGE_HOOKS)) return value;
  const view = value as HooksView;
  if (!Array.isArray(view.rows) || !Array.isArray(view.written)) return value;
  return {
    ...view,
    rows: view.rows.filter(
      (row) =>
        !isMessageHookEvent(row.hook.event) &&
        (row.approved === undefined || !isMessageHookEvent(row.approved.event)),
    ),
    written: view.written.filter((hook) => !isMessageHookEvent(hook.event)),
  } satisfies HooksView;
}
