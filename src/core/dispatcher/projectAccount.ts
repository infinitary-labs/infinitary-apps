import { resolve } from "node:path";
import { accountKeyOn } from "@shared/accountKeys";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  type AccountChoice,
  accountChoices,
  offeredForNewProject,
  offeredForProject,
} from "@shared/projectAccountChoices";
import { catalogEntry } from "@shared/providers";
import type { ProjectAccountOffer, ProjectAccountRef, RepoSetupSpec } from "@shared/repos";
import type { CoreServices } from "../coreServices";

/**
 * `inf:projects:account`: fix the one account a project's work runs on, or
 * clear it with null (`project-account.md`), and have the board read its
 * projects again. Only an account whose Use on includes the project is
 * taken; a refusal names what passes, and nothing is written. The project
 * page's Account row and the first mate's `project-account` line share it.
 */
export async function setProjectAccount(
  services: Services,
  projectId: string,
  account: string | null,
): Promise<{ id: string; account: string | null; was: string | null }> {
  return (await fixAccount(services, projectId, account)).changed;
}

type Services = Pick<CoreServices, "repos" | "tasks" | "vault" | "deviceSignIns">;

/** `setProjectAccount`, with the account it validated, so a caller names it without reading the lists again. */
async function fixAccount(
  services: Services,
  projectId: string,
  account: string | null,
): Promise<{
  changed: { id: string; account: string | null; was: string | null };
  chosen?: AccountChoice;
}> {
  let chosen: AccountChoice | undefined;
  if (account !== null) {
    const choices = await choicesOf(services);
    const offered = offeredForProject(choices, projectId);
    chosen = offered.find(({ key }) => key === account);
    if (!chosen) {
      const names = offered.map(namedAccount);
      throw new Error(
        names.length > 0
          ? m.settingsProjectsAccountRefused({
              account: nameOfKey(choices, account),
              choices: formatList(names),
            })
          : m.settingsProjectsAccountRefusedNone(),
      );
    }
  }
  const changed = services.repos.setProjectAccount(projectId, account);
  services.tasks.invalidatePresentation("projects");
  return { changed, ...(chosen ? { chosen } : {}) };
}

/**
 * What a folder inside a project that fixed an account asks before it becomes
 * a project of its own: that account, and the ones the new project may fix
 * instead (`ProjectAccountOffer`). Nothing is written. Undefined for any
 * setup that is no such project: not a folder here, one that joins a project,
 * one already on the list, or one whose holder fixed no account.
 */
export async function accountOfferFor(
  services: Services,
  spec: RepoSetupSpec,
  allowing: readonly ProjectAccountRef[] = [],
): Promise<ProjectAccountOffer | undefined> {
  if (spec.kind !== "adopt" || spec.computer !== undefined || spec.project !== undefined)
    return undefined;
  const checked = await services.repos.check(spec);
  if ("existing" in checked || checked.leftFolder) return undefined;
  const proposed = services.repos.proposedAccountFor(resolve(spec.path.trim()));
  if (proposed === undefined) return undefined;
  const choices = await choicesOf(services);
  const accounts = offeredForNewProject(
    choices,
    allowing.map(({ deviceId, accountId }) => accountKeyOn(deviceId ?? null, accountId)),
  );
  return {
    proposed: {
      key: proposed,
      name: nameOfKey(choices, proposed),
      serves: accounts.some(({ key }) => key === proposed),
    },
    accounts: accounts.map((choice) => ({ key: choice.key, name: namedAccount(choice) })),
  };
}

/**
 * The refusal that keeps a folder inside such a project from being saved
 * before the person chose its account: none given, or one the new project
 * could not fix. Nothing is written. The window and the setup card ask with
 * `accountOfferFor`, so this is the core's own guard for any other caller.
 */
export async function requireProjectAccount(
  services: Services,
  spec: RepoSetupSpec,
  allowing: readonly ProjectAccountRef[] = [],
): Promise<void> {
  if (spec.kind === "init") return;
  const offer = await accountOfferFor(services, spec, allowing);
  const given = spec.projectAccount;
  // A clone lands in the projects folder, inside no project: the card carries
  // the account it showed, which must still be one the new project may fix.
  if (!offer) {
    if (spec.kind !== "clone" || typeof given !== "string") return;
    const choices = await choicesOf(services);
    const serving = offeredForNewProject(
      choices,
      allowing.map(({ deviceId, accountId }) => accountKeyOn(deviceId ?? null, accountId)),
    );
    if (serving.some(({ key }) => key === given)) return;
    const names = serving.map(namedAccount);
    throw new Error(
      names.length > 0
        ? m.settingsProjectsAccountRefused({
            account: nameOfKey(choices, given),
            choices: formatList(names),
          })
        : m.settingsProjectsAccountRefusedNone(),
    );
  }
  if (given === undefined)
    throw new Error(
      (offer.proposed.serves
        ? m.settingsAddProjectAccountAsk
        : m.settingsAddProjectAccountAskLeftOut)({ account: offer.proposed.name }),
    );
  if (given !== null && !offer.accounts.some(({ key }) => key === given)) {
    const names = offer.accounts.map(({ name }) => name);
    throw new Error(
      names.length > 0
        ? m.settingsProjectsAccountRefused({
            account: nameOfKey(await choicesOf(services), given),
            choices: formatList(names),
          })
        : m.settingsProjectsAccountRefusedNone(),
    );
  }
}

/**
 * What follows the save of a new project: the sign-ins the person allowed to
 * work on it, the ones that could not be set returned as `accountAccessFailed`,
 * and the account they confirmed (`applyProjectAccount`) as `accountNote` when
 * it was refused late.
 */
export async function settleProjectAccounts(
  services: Services & Pick<CoreServices, "computerPort">,
  projectId: string | undefined,
  spec: RepoSetupSpec,
  accounts: readonly ProjectAccountRef[] | undefined,
): Promise<{ accountAccessFailed?: ProjectAccountRef[]; accountNote?: string }> {
  const accountAccessFailed: ProjectAccountRef[] = [];
  if (projectId && accounts)
    for (const account of accounts) {
      try {
        await services.computerPort.at(account.deviceId ?? null).signIns.set({
          kind: "allow-new-project",
          accountId: account.accountId,
          projectId,
        });
      } catch {
        accountAccessFailed.push(account);
      }
    }
  const accountNote = await applyProjectAccount(services, projectId, spec);
  return {
    ...(accountAccessFailed.length ? { accountAccessFailed } : {}),
    ...(accountNote ? { accountNote } : {}),
  };
}

/**
 * Fix the account the person confirmed for a project just saved (`null` or
 * none leaves it on any account its Use on allows). The refusal a new
 * project's Use on could still bring after the check is returned as the note
 * the window shows, never thrown, since the project is already saved.
 */
export async function applyProjectAccount(
  services: Services,
  projectId: string | undefined,
  spec: RepoSetupSpec,
): Promise<string | undefined> {
  const account =
    spec.kind === "init" || spec.project !== undefined ? undefined : spec.projectAccount;
  if (!projectId || typeof account !== "string") return undefined;
  try {
    await fixAccount(services, projectId, account);
    return undefined;
  } catch (caught) {
    return m.settingsAddProjectAccountNotTaken({
      reason: caught instanceof Error ? caught.message : String(caught),
    });
  }
}

/** Every account this Mac and each computer holds, paused ones too (`accountChoices`). */
async function choicesOf(
  services: Pick<CoreServices, "vault" | "deviceSignIns">,
): Promise<AccountChoice[]> {
  return accountChoices(await services.vault.views(), await services.deviceSignIns.read());
}

/** An account's words as the project's Account row names it, or the placeholder where no list holds it, never its key. */
function nameOfKey(choices: readonly AccountChoice[], key: string): string {
  const choice = choices.find((one) => one.key === key);
  return choice ? namedAccount(choice) : m.settingsProjectsAccountNameUnknown();
}

function namedAccount({ account, where }: AccountChoice): string {
  const named = m.settingsProjectsAccountsName({
    provider: catalogEntry(account.providerId)?.name ?? account.providerId,
    account: account.label,
  });
  return where ? m.settingsProjectsAccountsThere({ account: named, where }) : named;
}
