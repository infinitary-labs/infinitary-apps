import { RAIL_WIDTHS } from "@core/connection/cardCompatibility";
import { listsChange } from "@core/connection/contractChanges";

/**
 * A layout save as a home can read it: a home that does not list the change
 * reads the layout strictly and would refuse one carrying `railWidths`, which
 * would also lose the collapse, hide and move that save carries. The widths
 * stay in this window until that home is built with the change.
 */
export function railWidthsFor(
  channel: string,
  rawArgs: unknown[],
  homeChanges: readonly string[] | null,
): unknown[] {
  if (channel !== "inf:settings:layout:set" || listsChange(homeChanges, RAIL_WIDTHS))
    return rawArgs;
  const [layout, ...rest] = rawArgs;
  if (typeof layout !== "object" || layout === null || !("railWidths" in layout)) return rawArgs;
  const { railWidths: _kept, ...older } = layout;
  return [older, ...rest];
}
