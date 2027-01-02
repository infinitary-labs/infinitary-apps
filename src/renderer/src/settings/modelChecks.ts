import type { AccountView } from "@shared/accounts";
import * as m from "@shared/i18n/messages.generated";
import type { ModelCheckOutcome } from "@shared/modelCheck";
import { catalogEntry } from "@shared/providers";
import { create } from "zustand";
import { checkedLines, checkLineText, type ModelCheckNames } from "./modelCheckWords";

export {
  checkedLines,
  checkLineText,
  computerModelCheck,
  type ModelCheckNames,
  offersModelCheck,
} from "./modelCheckWords";

/**
 * Check for new models (docs/model-lists.md, "Checking one account now"):
 * what each account row says about its last check, this Mac's own and each
 * computer that runs work's, kept in a store so the row's menu item and the
 * command search entry, which runs from anywhere, tell the same row.
 */

/**
 * A row's line: its check running, or how it ended in the row's words, with
 * what the read found about a missing model on lines of their own.
 */
export type ModelCheckLine =
  | { state: "running" }
  | {
      state: "done";
      outcome: ModelCheckOutcome | "refused";
      text: string;
      details?: readonly string[];
      lists?: readonly ModelCheckNames[];
    };

/**
 * How long "Checked just now" and a failure's line stay under the row: past
 * a minute "just now" is no longer true, and the lists show the result.
 */
export const CHECK_LINE_SHOWN_MS = 60_000;

export const useModelChecks = create<{ lines: Readonly<Record<string, ModelCheckLine>> }>(() => ({
  lines: {},
}));

/**
 * The store's key for a row's line: this Mac's account by its id, a
 * computer that runs work's as `accountId@deviceId`, since each computer
 * names its own accounts.
 */
export function checkLineKey(accountId: string, deviceId?: string): string {
  return deviceId ? `${accountId}@${deviceId}` : accountId;
}

function setLine(key: string, line: ModelCheckLine | undefined): void {
  useModelChecks.setState((state) => {
    const { [key]: _was, ...rest } = state.lines;
    return { lines: line ? { ...rest, [key]: line } : rest };
  });
}

/**
 * Checks one account now and tells its row, on the computer that runs work
 * `deviceId` names, else this Mac. A second press while the check runs
 * starts nothing more. Never rejects: a refused request is told on the row
 * in its own words.
 */
export async function checkModels(
  account: Pick<AccountView, "id" | "providerId">,
  deviceId?: string,
): Promise<void> {
  const accountId = account.id;
  const key = checkLineKey(accountId, deviceId);
  const providerName = catalogEntry(account.providerId)?.name ?? account.providerId;
  if (useModelChecks.getState().lines[key]?.state === "running") return;
  setLine(key, { state: "running" });
  let done: ModelCheckLine;
  try {
    const { outcome, list } = await window.infinitary.models.check(accountId, deviceId);
    done =
      outcome === "checked"
        ? { state: "done", outcome, ...checkedLines(list) }
        : { state: "done", outcome, text: checkLineText(outcome, providerName) };
  } catch (error) {
    done = {
      state: "done",
      outcome: "refused",
      text:
        error instanceof Error && error.message
          ? error.message
          : m.settingsSubscriptionsModelCheckFailed(),
    };
  }
  setLine(key, done);
  setTimeout(() => {
    if (useModelChecks.getState().lines[key] === done) setLine(key, undefined);
  }, CHECK_LINE_SHOWN_MS);
}
