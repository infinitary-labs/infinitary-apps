import { accountKeyOn } from "./accountKeys";
import type { AccountView } from "./accounts";
import { servesProjectWork } from "./accountUseOn";
import { type DeviceSignIns, signInPlace, wordedPlace } from "./signIns";

/** An account a project could fix, with the key its work is routed by. */
export type AccountChoice = {
  /** The key Use on and routing name it by (`accountKeyOn`): its id here, `id@computer` on a computer. */
  key: string;
  account: AccountView;
  /** Where a computer's account lives, in words; none for this Mac's own. */
  where?: string | undefined;
};

/**
 * Every account, paused ones too, this Mac's own then each computer's as it
 * last said them: the one list that names an account a project fixed whatever
 * its standing, and the menu's candidates (`offeredForProject`).
 */
export function accountChoices(
  own: readonly AccountView[],
  computers: readonly DeviceSignIns[],
): AccountChoice[] {
  return [
    ...own.map((account) => ({ key: accountKeyOn(null, account.id), account })),
    ...computers.flatMap((device) =>
      (device.signIns?.accounts ?? []).map((account) => ({
        key: accountKeyOn(device.deviceId, account.id),
        account,
        where: wordedPlace(signInPlace(device)).where,
      })),
    ),
  ];
}

/**
 * The enabled accounts whose Use on includes the project: the only ones its
 * menu offers and a choice is accepted for (`servesProjectWork`).
 */
export function offeredForProject(
  choices: readonly AccountChoice[],
  projectId: string,
): AccountChoice[] {
  return choices.filter(
    ({ key, account }) =>
      account.enabled && servesProjectWork({ key, useOn: account.useOn }, { id: projectId }),
  );
}

/**
 * The enabled accounts a project not yet saved may fix: those on All
 * projects, and those the person is allowing to take it as it is added
 * (`allowing`, their keys). An account whose Use on lists projects cannot
 * name one that does not exist yet.
 */
export function offeredForNewProject(
  choices: readonly AccountChoice[],
  allowing: readonly string[] = [],
): AccountChoice[] {
  return choices.filter(
    ({ key, account }) =>
      account.enabled && (allowing.includes(key) || account.useOn === undefined),
  );
}
