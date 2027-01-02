import { type KnowledgeDirectionRow, standsAsYes } from "@shared/knowledge";
import type { ReviewVerdict } from "@shared/rigor";

export const MERGE_DECISION_DEADLINE_MS = 20_000;

export type MergeDirection = Pick<
  KnowledgeDirectionRow,
  "id" | "origin" | "heard" | "revision" | "scope" | "text"
> & { scopePending?: true };
/**
 * A direction as the author receives it: `heard` is the mark of the
 * person's yes, there only while the direction stands as one (`standsAsYes`),
 * so an unconfirmed or paused direction never merges a change while its ban
 * or ask-first words still hold one.
 */
export function mergeDirectionOf(
  row: KnowledgeDirectionRow & { scopePending?: true },
): MergeDirection {
  const { id, origin, revision, scope, text, confirmed } = row;
  if (row.scopePending) return { id, origin, revision, scope, text, scopePending: true };
  if (!standsAsYes(row) || !confirmed) return { id, origin, revision, scope, text };
  const { from, card, title } = confirmed;
  const heard = row.heard ?? { from, ...(card ? { card } : {}), ...(title ? { title } : {}) };
  return { id, origin, heard, revision, scope, text };
}

/**
 * How a merge where the project lives is made. On a host with change requests
 * the app's own sign-in makes it: `login` is null while the app holds none it
 * can name, and `batched` when the change goes in with the project's other
 * approved changes, which picks another way of merging. On any other host the
 * app only pushes with git, to the host `pushedTo` names; null is a repository
 * at a folder path.
 */
export type MergingSignIn =
  | { host: string; login: string | null; batched?: boolean }
  | { pushedTo: string | null };

export type MergeChoice = `merge:d:${string}` | `ask:d:${string}` | "none" | "unsure";

/**
 * The review in a sentence that says whether it passed, so a direction that
 * makes a passed review a condition is judged on a recorded fact, never on a
 * verdict's stored word or an empty value.
 */
export function reviewFact(verdict: ReviewVerdict | null): string {
  // i18n-exempt: facts served to the merge author
  const words = {
    pass: "An independent review passed for this version.",
    findings:
      "No independent review has passed for this version: the review of it had findings, so it did not pass.",
    blocked:
      "No independent review has passed for this version: the review of it was blocked before it could pass.",
    none: "No independent review has passed for this version. The app keeps this record itself, so nothing is missing from it.",
  } satisfies Record<ReviewVerdict | "none", string>;
  return words[verdict ?? "none"];
}

/**
 * The account in words that hold for every sign-in the app keeps: each is one
 * the person signed in with, which may be their own or one they keep for this,
 * and the host shows the merge as that account's. The way is the rule the app
 * picks one by (`changeMergeWay`, `mergeWayFor`), since what the project
 * allows is read on the host only as the merge goes out. A plain Git host's
 * merge is `PlainGitForge.putIn`, whose sign-in is whichever git finds.
 */
export function mergeMadeWith(signIn: MergingSignIn | null): string {
  if (!signIn)
    // i18n-exempt: a fact served to the merge author
    return "The app merges with git in the project's own copy on the person's computer, through no account or sign-in on a code host.";
  if ("pushedTo" in signIn) {
    // i18n-exempt: a fact served to the merge author
    const way =
      "It is a fast-forward: every commit of the change goes in as it is, with no squash, rebase or merge commit.";
    return signIn.pushedTo === null
      ? // i18n-exempt: a fact served to the merge author
        `The app merges by pushing the change with git from the project's own copy to the repository it comes from, kept at a folder path, through no account or sign-in on a code host. ${way}`
      : // i18n-exempt: a fact served to the merge author
        `The app merges by pushing the change with git from the project's own copy to ${signIn.pushedTo}. It holds no sign-in of its own there: git uses whatever sign-in the person's computer has for ${signIn.pushedTo}, which may be the person's own account; the app does not know which account that is. ${way}`;
  }
  const { host, login, batched } = signIn;
  // i18n-exempt: a fact served to the merge author
  const account = login ? `the account ${JSON.stringify(login)}` : "an account it cannot name now";
  const way = batched
    ? // i18n-exempt: a fact served to the merge author
      "It puts the change in with the project's other approved changes, each as one commit of its own, by a rebase merge or a merge commit. Which of the two is not known yet, so it may be either, and never a squash."
    : // i18n-exempt: a fact served to the merge author
      "It makes a squash merge. Only in a project whose settings allow none does it make a rebase merge, or else a merge commit, so take this merge as a squash.";
  // i18n-exempt: a fact served to the merge author
  return `The app merges on ${host} through its own sign-in there, the one the person gave it, for ${account}. ${host} shows that account as the one that merged. It may be the person's own account or one they keep for the app; which of the two is not known. ${way}`;
}

export function mergeGoesInto(branch: string | null): string {
  return branch === null
    ? // i18n-exempt: a fact served to the merge author
      "The app does not know which branch this merge puts the change into."
    : // i18n-exempt: a fact served to the merge author
      `This merge puts the change into the branch ${JSON.stringify(branch)}, and into no other.`;
}
