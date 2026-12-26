import * as m from "@shared/i18n/messages.generated";
import type { PanelSignInName } from "@shared/panelSignIns";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { type QuotaProviderView, type QuotaSnapshotView, servedProviderOf } from "@shared/quota";

/**
 * What a panel, a card and the published views call each account
 * (`QuotaProviderView.panelAccountLabel`; docs/personal-panels.md, "The
 * app's own data: the reads a panel declares"). The vault renames a Claude account to the email its
 * client reports on every read (`AccountVault.noteCredentialRead`), so a
 * Claude row is named by its place among the vault's Claude accounts, in the
 * order Settings lists them, paused ones counted: the second stays
 * "Account 2" while the first is paused. Every other row keeps its
 * `accountLabel`, the name the person gave or kept. A Claude row whose
 * account the vault no longer lists gets no name rather than its email.
 */
export function stampPanelAccountLabels(
  snapshot: QuotaSnapshotView,
  claudeAccountIds: readonly string[],
): QuotaSnapshotView {
  return {
    ...snapshot,
    providers: snapshot.providers.map((row) => stampRow(row, claudeAccountIds)),
  };
}

function stampRow(row: QuotaProviderView, claudeAccountIds: readonly string[]): QuotaProviderView {
  const { panelAccountLabel: _was, ...rest } = row;
  if (servedProviderOf(row.provider) !== CLAUDE_PROVIDER_ID) {
    return row.accountLabel === undefined ? rest : { ...rest, panelAccountLabel: row.accountLabel };
  }
  const place = row.accountId === undefined ? -1 : claudeAccountIds.indexOf(row.accountId);
  if (place < 0) return rest;
  return { ...rest, panelAccountLabel: placeName(place) };
}

function placeName(place: number): string {
  return m.accountsPanelPlace({ number: String(place + 1) });
}

/** A Claude account as a vault lists it: its label, and the email its client last reported. */
type ClaudeSignIn = { label: string; identity?: string | undefined };

/**
 * The name each Claude sign-in email goes by in the published views' lines
 * (`QuotaSnapshotView.panelSignInNames`): the vault's label and the email its
 * client reports both name an account, and a line says either. This computer's
 * accounts take the names their quota rows take, by place; the accounts of
 * computers that run work, then the sign-ins `earlier` named that neither
 * lists now (a removed account, a computer that has not said its sign-ins
 * since the home started), take the places after them, so an old line about
 * an account no longer listed still names it, and no name stands for two
 * accounts. A sign-in is a string holding "@": the vault's own words for a
 * Claude account it has no email for ("Personal", "Account #2") are no one's.
 */
export function panelSignInNames(
  here: readonly ClaudeSignIn[],
  there: readonly ClaudeSignIn[],
  earlier: readonly PanelSignInName[] = [],
): PanelSignInName[] {
  const named = new Map<string, PanelSignInName>();
  const nameOf = (signIn: string) => named.get(signIn.toLowerCase())?.name;
  const name = (signIns: readonly string[], as: string) => {
    for (const signIn of signIns)
      if (nameOf(signIn) === undefined) named.set(signIn.toLowerCase(), { signIn, name: as });
  };
  here.forEach((account, place) => {
    name(signInsOf(account), placeName(place));
  });
  const earlierAccounts = new Map<string, string[]>();
  for (const entry of earlier)
    earlierAccounts.set(entry.name, [...(earlierAccounts.get(entry.name) ?? []), entry.signIn]);
  let next = here.length;
  for (const signIns of [...there.map(signInsOf), ...earlierAccounts.values()]) {
    if (signIns.every((signIn) => nameOf(signIn) !== undefined)) continue;
    const known = signIns.map(nameOf).find((found) => found !== undefined);
    name(signIns, known ?? placeName(next++));
  }
  return [...named.values()];
}

/** A Claude account with the organization its client last said it signs in under, when it said one. */
type ClaudeAccount = ClaudeSignIn & { organization?: string | undefined };

/** The names in force now: each known sign-in's, and the home's own Claude accounts in their places. */
export type ClaudeNames = {
  signIns: readonly PanelSignInName[];
  here: readonly ClaudeAccount[];
};

/**
 * Names the Claude accounts of computers that run work, each computer's in the
 * order it lists them. An account is the home's, or another computer's, only
 * when their sign-in and organization agree: one email can hold a work seat
 * and a personal plan, two allowances (`ClaudeAuth`). One that has not said
 * its organization is the email's only known account, or its own while the
 * email has several. A computer never holds one login twice, so accounts it
 * lists that cannot be told apart are each their own. An account new to the
 * home takes the name its sign-in goes by in the feed's lines while no other
 * account has it, or the next place no account holds.
 */
export function claudeAccountNames(
  names: ClaudeNames,
  there: readonly (readonly ClaudeAccount[])[],
): string[][] {
  const organizations = new Map<string, Set<string>>();
  for (const account of [names.here, ...there].flat()) {
    const signIn = signInOf(account);
    if (signIn === undefined || !account.organization) continue;
    const known = organizations.get(signIn) ?? new Set();
    organizations.set(signIn, known.add(account.organization));
  }
  const loginOf = (account: ClaudeAccount): string | undefined => {
    const signIn = signInOf(account);
    if (signIn === undefined) return undefined;
    const known = [...(organizations.get(signIn) ?? [])];
    if (!account.organization && known.length > 1) return undefined;
    return JSON.stringify([signIn, account.organization || known[0]]);
  };
  const here = names.here.map(loginOf);
  const logins = there.map((accounts) => accounts.map(loginOf));
  const unclear = new Set(
    [here, ...logins].flatMap((listed) =>
      listed.filter((login, index) => listed.indexOf(login) !== index),
    ),
  );
  const byLogin = new Map(here.map((login, place) => [login, placeName(place)]));
  const bySignIn = new Map(names.signIns.map((entry) => [entry.signIn.toLowerCase(), entry.name]));
  const taken = new Set(names.here.map((_account, place) => placeName(place)));
  const kept = new Set(bySignIn.values());
  let next = names.here.length;
  const newName = (account: ClaudeAccount): string => {
    let name = bySignIn.get(signInOf(account) ?? "");
    if (name === undefined || taken.has(name)) {
      while (kept.has(placeName(next))) next++;
      name = placeName(next++);
    }
    taken.add(name);
    return name;
  };
  return there.map((accounts, computer) =>
    accounts.map((account, index) => {
      const login = logins[computer]?.[index];
      if (login === undefined || unclear.has(login)) return newName(account);
      const name = byLogin.get(login) ?? newName(account);
      byLogin.set(login, name);
      return name;
    }),
  );
}

function signInOf(account: ClaudeSignIn): string | undefined {
  return signInsOf(account).at(-1)?.toLowerCase();
}

function signInsOf(account: ClaudeSignIn): string[] {
  return [account.label, account.identity ?? ""].filter((text) => text.includes("@"));
}
