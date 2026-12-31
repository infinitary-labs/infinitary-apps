import { accountOnKey } from "@shared/accountKeys";
import type { AccountView } from "@shared/accounts";
import { servesProjectWork } from "@shared/accountUseOn";
import * as m from "@shared/i18n/messages.generated";
import {
  type AccountChoice,
  accountChoices,
  offeredForProject,
} from "@shared/projectAccountChoices";
import { catalogEntry } from "@shared/providers";
import type { DeviceSignIns } from "@shared/signIns";

export function namedProjectAccount(account: AccountView, where?: string): string {
  const named = m.settingsProjectsAccountsName({
    provider: catalogEntry(account.providerId)?.name ?? account.providerId,
    account: account.label,
  });
  return where ? m.settingsProjectsAccountsThere({ account: named, where }) : named;
}

const nameOf = ({ account, where }: AccountChoice) => namedProjectAccount(account, where);

/**
 * The accounts a project's work may run on (docs/subscriptions-tab.md, "Use
 * on"), named as its Account row names them: by provider and label, a
 * computer's with where it is, since two providers' accounts often share a
 * label such as Personal. Undefined while no account anywhere is
 * limited, when every account serves every project and the row lists none.
 */
export function projectAccountNames(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
): string[] | undefined {
  const every = [...own, ...computers.flatMap((device) => device.signIns?.accounts ?? [])];
  if (!every.some((account) => account.useOn !== undefined)) return undefined;
  return offeredForProject(accountChoices(own, computers), projectId).map(nameOf);
}

/** What the project page's Account row shows for the account a project fixed (`project-account.md`). */
export type ProjectAccountRow = {
  /** The menu's accounts: only those whose Use on includes the project. */
  offered: { key: string; name: string }[];
  /** The fixed account, when the project has one, and why it cannot run work now. */
  fixed?: {
    key: string;
    /** Its name, or a placeholder while it is removed or not yet read; never its key. */
    name: string;
    /** `unknown` until the place the account lives on has said which accounts it holds. */
    state: "ready" | "removed" | "left-out" | "unknown";
  };
};

/**
 * The Account row's menu and the fixed account's standing, read from the
 * same lists the choice is refused against (`accountChoices`). The row
 * shows only with a choice to make or a fixed account to explain. A paused
 * account is still found by its name; the account is `removed` only once the
 * place it lives on has reported its accounts without it, never while that
 * list has not arrived (`ownLoaded` is false until this Mac's own has).
 */
export function projectAccountRow(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
  fixed: string | undefined,
  ownLoaded = true,
): ProjectAccountRow | undefined {
  const choices = accountChoices(own, computers);
  const offered = offeredForProject(choices, projectId);
  const row: ProjectAccountRow = {
    offered: offered.map((one) => ({ key: one.key, name: nameOf(one) })),
  };
  if (fixed !== undefined) {
    const found = choices.find(({ key }) => key === fixed);
    const heard = new Set<string | null>(
      computers.filter(({ signIns }) => signIns).map(({ deviceId }) => deviceId),
    );
    if (ownLoaded) heard.add(null);
    row.fixed = {
      key: fixed,
      name: found ? nameOf(found) : m.settingsProjectsAccountNameUnknown(),
      state: found
        ? servesProjectWork({ key: fixed, useOn: found.account.useOn }, { id: projectId })
          ? "ready"
          : "left-out"
        : heard.has(accountOnKey(fixed).deviceId)
          ? "removed"
          : "unknown",
    };
  }
  return fixed !== undefined || choices.length > 1 ? row : undefined;
}

/**
 * The phone's note on a project that fixed an account: the account it uses,
 * or why its work waits. Undefined for a project that fixed none, whose note
 * is the accounts its Use on allows (`projectAccountNames`), and while the
 * lists that name the account have not arrived.
 */
export function projectAccountNote(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
  projectId: string,
  fixed: string | undefined,
  ownLoaded = true,
): { text: string; warn: boolean } | undefined {
  const standing = projectAccountRow(own, computers, projectId, fixed, ownLoaded)?.fixed;
  if (!standing || standing.state === "unknown") return undefined;
  if (standing.state === "removed") return { text: m.settingsProjectsAccountGone(), warn: true };
  const account = standing.name;
  return standing.state === "left-out"
    ? { text: m.settingsProjectsAccountLeftOut({ account }), warn: true }
    : { text: m.settingsProjectsAccountLine({ account }), warn: false };
}
