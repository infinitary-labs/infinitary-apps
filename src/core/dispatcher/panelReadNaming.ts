import {
  type PanelRead,
  type PanelSignInName,
  panelNamed,
  panelNamedParts,
} from "@shared/panelSignIns";
import { inTurns } from "../turnParts";

/**
 * Naming helpers for a panel's or card's reads (`inf:feed:recent`,
 * `inf:tasks:detail`): each Claude sign-in email is written as its account's
 * name from the newest allowance reading (`panel-read-names.md`).
 */
export function panelNamesFor(
  read: PanelRead | undefined,
  latestNames: () => readonly PanelSignInName[],
): readonly PanelSignInName[] {
  return read?.panel ? latestNames() : [];
}

export function createPanelReadNaming(latestNames: () => readonly PanelSignInName[]): {
  namedFor: <T>(read: PanelRead | undefined, value: T) => T;
  namedForInTurns: <T>(read: PanelRead | undefined, value: T) => T | Promise<T>;
} {
  const namedFor = <T>(read: PanelRead | undefined, value: T): T =>
    panelNamed(value, panelNamesFor(read, latestNames));
  const namedForInTurns = <T>(read: PanelRead | undefined, value: T): T | Promise<T> =>
    read?.panel ? inTurns(panelNamedParts(value, panelNamesFor(read, latestNames))) : value;
  return { namedFor, namedForInTurns };
}
