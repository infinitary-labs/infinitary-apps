import type { AccountView } from "@shared/accounts";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { checksModelsFree, type ModelCheckList, type ModelCheckOutcome } from "@shared/modelCheck";
import type { DeviceSignIns } from "@shared/signIns";
import { levelList } from "./levelDrops";

/** What a check for new models says, and where it is offered, for the window's rows and the phones' page. */

/** Models a check found that the account offers and Infinitary will not run, under what holds them back. */
export type ModelCheckNames = { label: string; names: readonly string[] };

/** The row's words for how a check ended. */
export function checkLineText(outcome: ModelCheckOutcome, providerName: string): string {
  switch (outcome) {
    case "checked":
      return m.settingsSubscriptionsModelCheckDone();
    case "busy":
      return m.settingsSubscriptionsModelCheckBusy();
    case "signed-out":
      return m.settingsSubscriptionsModelCheckSignedOut();
    case "timed-out":
      return m.settingsSubscriptionsModelCheckTimedOut();
    case "missing":
      return m.settingsSubscriptionsModelCheckMissing({ provider: providerName });
    case "failed":
      return m.settingsSubscriptionsModelCheckFailed();
    case "none":
      return m.settingsSubscriptionsModelCheckNone();
  }
}

/**
 * What a checked read found, one line each: the main line names the Codex or
 * Claude Code version the list was asked as; then each model the Models
 * board marks new and where it sits, or that none is; then the catalog's
 * date. The models the account offers that Infinitary cannot run yet, and
 * those that never run with a ChatGPT account, are lists of their own.
 */
export function checkedLines(list: ModelCheckList | undefined): {
  text: string;
  details?: string[];
  lists?: ModelCheckNames[];
} {
  // An answer naming a version and no program is an older home's, which named Codex alone.
  const text = !list?.clientVersion
    ? m.settingsSubscriptionsModelCheckDone()
    : list.client === "claude-code"
      ? m.settingsSubscriptionsModelCheckDoneClaude({ version: list.clientVersion })
      : m.settingsSubscriptionsModelCheckDoneAsked({ version: list.clientVersion });
  const details = [
    ...(list?.newModels === undefined
      ? []
      : list.newModels.length === 0
        ? [m.settingsSubscriptionsModelCheckNoNew()]
        : list.newModels.map((model) =>
            model.slots.length > 0
              ? m.settingsSubscriptionsModelCheckNewUsedAt({
                  model: model.name ?? model.id,
                  levels: levelList(model.slots),
                })
              : m.settingsSubscriptionsModelCheckNewNotInUse({ model: model.name ?? model.id }),
          )),
    ...(list?.catalogAt !== undefined
      ? [
          m.settingsSubscriptionsModelCheckCatalog({
            date: formatDate(list.catalogAt, { year: "numeric", month: "short", day: "numeric" }),
          }),
        ]
      : []),
  ];
  const lists = [
    { label: m.settingsSubscriptionsModelCheckCannotRun(), models: list?.cannotRun ?? [] },
    { label: m.settingsSubscriptionsModelCheckChatGpt(), models: list?.failsWithChatGpt ?? [] },
  ]
    .filter(({ models }) => models.length > 0)
    .map(({ label, models }) => ({ label, names: models.map((model) => model.name ?? model.id) }));
  return {
    text,
    ...(details.length > 0 ? { details } : {}),
    ...(lists.length > 0 ? { lists } : {}),
  };
}

/**
 * Whether a row offers Check for new models: an account switched on, on this
 * Mac or on a computer that runs work, whose provider has a read that sends
 * nothing the person must approve.
 */
export function offersModelCheck(account: Pick<AccountView, "providerId" | "enabled">): boolean {
  return account.enabled && checksModelsFree(account.providerId);
}

/**
 * What a computer that runs work's row offers: nothing when its account
 * offers no check; the item dim, saying to update Infinitary there, while
 * that computer is in reach and cannot take the check; else the check. A
 * computer out of reach still offers it, whatever its version, and its check
 * answers failed.
 */
export function computerModelCheck(
  device: Pick<DeviceSignIns, "modelCheck" | "reach"> & { who: string },
  account: Pick<AccountView, "providerId" | "enabled">,
): { off: string } | { on: true } | null {
  if (!offersModelCheck(account)) return null;
  return device.modelCheck || device.reach !== "in-reach"
    ? { on: true }
    : { off: m.viewModelCheckUpdateThere({ mac: device.who }) };
}
