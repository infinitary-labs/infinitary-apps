import { z } from "zod";
import * as m from "./i18n/messages.generated";

/**
 * Use on (docs/subscriptions-tab.md, "Use on"): the projects an account may
 * serve. Absent is All projects, as on every account saved before the
 * setting existed; a list is Selected projects, by project id. A project may
 * also fix one account (docs/subscriptions-tab.md, "A project's Account");
 * `servesProjectWork` is the one rule every routing path reads, with `usedOn`
 * as its Use on half.
 */

/** The most projects one account's Use on lists; more is refused, never cut. */
export const USE_ON_MAX = 200;

export const useOnSchema = z.array(z.string().min(1).max(128)).min(1).max(USE_ON_MAX);
export type UseOn = z.infer<typeof useOnSchema>;

/**
 * Whether an account whose Use on is `useOn` may serve work in `projectId`.
 * Work tied to no project (`null`), such as the first mate's own seat or a
 * question asked outside any task, may use only an account on All projects.
 */
export function usedOn(useOn: readonly string[] | undefined, projectId: string | null): boolean {
  if (useOn === undefined) return true;
  return projectId !== null && useOn.includes(projectId);
}

/**
 * The project whose work a pick serves, and the one account it fixed: the
 * account's key as Use on names accounts, this Mac's by its id and a
 * computer's by `accountKey`. Absent is Any account its Use on allows, as
 * every project saved before the setting existed. An empty string fixes an
 * account nothing is named, such as one on a computer that cannot read the
 * setting, so no account serves the project there.
 */
export type ProjectSeat = { id: string | null; account?: string | undefined };

/** An account as the rule reads it: its key and its Use on. */
export type SeatAccount = { key: string; useOn?: readonly string[] | undefined };

/**
 * Why an account may not run the project's work: `fixed` when the project
 * fixed another account, `use-on` when the account's own Use on leaves the
 * project out; undefined when it may. The fixed account is judged first, so
 * every other account reads `fixed` whatever its Use on says.
 */
export function leftOutOf(
  account: SeatAccount,
  project: ProjectSeat,
): "fixed" | "use-on" | undefined {
  if (project.account !== undefined && project.account !== account.key) return "fixed";
  return usedOn(account.useOn, project.id) ? undefined : "use-on";
}

/**
 * Whether an account may serve work in the project: its Use on allows the
 * project (`usedOn`) and the project fixed no other account. The first
 * mate's seat and work tied to no project never call it; they read `usedOn`.
 */
export function servesProjectWork(account: SeatAccount, project: ProjectSeat): boolean {
  return leftOutOf(account, project) === undefined;
}

/**
 * A Use on list as saved: each project once, in the order given, and absent
 * for an empty list, which would serve nothing.
 */
export function savedUseOn(projects: readonly string[] | null): UseOn | undefined {
  if (projects === null) return undefined;
  const once = [...new Set(projects)];
  if (once.length === 0) throw new Error("Choose at least one project, or All projects.");
  return useOnSchema.parse(once);
}

/**
 * A computer's binding refused because every account there that could serve
 * it leaves the task's project out of its Use on: its open answers
 * `leftOut`, so the home says its own Use on wait.
 */
export class UseOnLeftOut extends Error {
  constructor() {
    super(m.placeUseOnNoneHere());
    this.name = "UseOnLeftOut";
  }
}
