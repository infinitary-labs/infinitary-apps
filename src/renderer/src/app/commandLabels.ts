import * as m from "@shared/i18n/messages.generated";
import type { WindowCommandId } from "@shared/keyboard";
import { crewOrbit } from "../character/crew/crewSignal";

/**
 * Labels that stand in for a catalog command's own as the window stands, for
 * command search and for `infinitary-axi window commands` alike, so the two
 * lists name a command the same way. The crew's pages are project groups
 * while the crew animation is grouped by project.
 */
export function windowCommandLabels(): Partial<Record<WindowCommandId, string>> {
  return crewOrbit().byProject
    ? {
        "computers.previous": m.crewPreviousProjects(),
        "computers.next": m.crewNextProjects(),
      }
    : {};
}
