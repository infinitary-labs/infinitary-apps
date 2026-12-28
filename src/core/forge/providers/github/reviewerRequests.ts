import type { PullReviewer } from "@shared/pullReview";
import {
  type ForgeChange,
  ForgeError,
  isSignInForgeFailure,
  type ReviewerAccess,
} from "../../forge";

/** GitHub's REST call as the forge makes it: method, path, body, API version, then the hook run just before the send. */
export type GithubCall = (
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  version?: string,
  beforeSend?: () => void,
) => Promise<unknown>;

/**
 * Asks `logins` to review the pull request (docs/forge.md, "Asking for a review
 * from the merge card"). The head is read again first, as the ready step does:
 * a request is for the version the captain saw.
 */
export async function requestGithubReviewers(
  call: GithubCall,
  repoPath: string,
  apiVersion: string,
  change: ForgeChange,
  logins: readonly string[],
  beforeSend: () => void,
): Promise<string[]> {
  const pull = (await call("GET", `${repoPath}/pulls/${change.number}`)) as {
    head: { sha: string };
    state: string;
  };
  if (pull.head.sha !== change.headSha || pull.state !== "open")
    throw new ForgeError("refused", "The pull request changed; read its current version first.");
  const answer = (await call(
    "POST",
    `${repoPath}/pulls/${change.number}/requested_reviewers`,
    { reviewers: [...logins] },
    apiVersion,
    beforeSend,
  )) as { requested_reviewers?: { login?: string }[] } | null;
  return (answer?.requested_reviewers ?? []).flatMap((who) => (who.login ? [who.login] : []));
}

/** Whether GitHub lets each login approve here: write access or more. */
export async function githubReviewerAccess(
  call: GithubCall,
  repoPath: string,
  logins: readonly string[],
): Promise<Record<string, ReviewerAccess>> {
  const read = async (login: string): Promise<[string, ReviewerAccess]> => {
    try {
      const answer = (await call(
        "GET",
        `${repoPath}/collaborators/${encodeURIComponent(login)}/permission`,
      )) as { permission?: string } | null;
      return [
        login,
        ["admin", "maintain", "write"].includes(answer?.permission ?? "") ? "able" : "cannot",
      ];
    } catch (caught) {
      if (isSignInForgeFailure(caught)) throw caught;
      // A login GitHub does not know has no access to give.
      if (caught instanceof ForgeError && caught.failure === "not-found") return [login, "cannot"];
      return [login, "unknown"];
    }
  };
  return Object.fromEntries(await Promise.all(logins.map(read)));
}

/**
 * Who is outstanding on a pull request. GitHub's REST users stay in the fact
 * even where the review read failed or lists fewer, so a person already asked
 * is never asked twice; the review's richer entries (teams, code owners) lead.
 * With nothing known, a read that names recipients keeps the review's own
 * answer (absent when unread).
 */
export function requestedReviewersField(
  rest: readonly { login?: string }[] | undefined,
  waiting: PullReviewer[] | undefined,
  recipients: boolean,
): { requestedReviewers?: PullReviewer[] } {
  const known = waiting ?? [];
  const users = (rest ?? []).flatMap((who) =>
    who.login &&
    !known.some((one) => !one.team && one.name.toLowerCase() === who.login?.toLowerCase())
      ? [{ name: who.login }]
      : [],
  );
  if (known.length || users.length) return { requestedReviewers: [...known, ...users] };
  return recipients && waiting ? { requestedReviewers: waiting } : {};
}
