import type { ThisMac } from "@shared/devices";
import { isView } from "../devices/viewWords";

/**
 * Whether the first mate's computer opens a terminal in a task's working copy
 * (docs/terminals.md, "In a task's working copy"): always here, and on a view
 * once its home lists the `task-terminals` change.
 */
export function homeTakesTaskTerminals(mac: ThisMac | null): boolean {
  return !isView(mac) || mac.taskTerminals === true;
}
