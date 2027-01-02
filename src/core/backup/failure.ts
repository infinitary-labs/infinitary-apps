import * as m from "@shared/i18n/messages.generated";
import { ShareGitHubError } from "../listings/shareGitHub";
import { GitTookTooLong } from "../workspace/gitProcess";
import { BackupRefusal, BackupWaiting } from "./repository";

/**
 * What a failed backup tells the person, in a catalog sentence, and whether
 * the backup stops for it. Git's own line is for the log: it can name the
 * command and its scratch folder.
 *
 * A refusal (the branch moved, no rights, no repository, a question) stops
 * the backup until the captain acts. A lost connection, a time-out or a
 * failure git does not explain keeps the reason in view and tries again.
 */
export function classifyFailure(caught: unknown): { text: string; stops: boolean } {
  return classified(caught, { failed: m.backupFailed(), timedOut: m.backupTimedOut() });
}

/**
 * The same sorting for a request a person made (attach, a list, a restore):
 * nothing runs such a request again, so a failure that passes by itself says
 * to try again instead of promising the backup will.
 */
export function requestFailure(caught: unknown): string {
  return classified(caught, {
    failed: m.backupRequestFailed(),
    timedOut: m.backupRequestTimedOut(),
  }).text;
}

/** GitHub's answer when the sign-in's allowance is spent, a wait that passes by itself. */
function isRateLimit(caught: ShareGitHubError): boolean {
  return (
    caught.status === 429 ||
    (caught.status === 403 && /rate limit|abuse detection|retry later/i.test(caught.message))
  );
}

function classified(
  caught: unknown,
  retry: { failed: string; timedOut: string },
): { text: string; stops: boolean } {
  if (caught instanceof BackupWaiting) return { text: caught.message, stops: false };
  if (caught instanceof BackupRefusal) return { text: caught.message, stops: true };
  if (caught instanceof GitTookTooLong) return { text: retry.timedOut, stops: false };
  if (caught instanceof ShareGitHubError) {
    if (isRateLimit(caught) || caught.status >= 500 || caught.status === 0)
      return { text: retry.failed, stops: false };
    if (caught.status === 403 || caught.status === 401)
      return { text: m.backupNoRights(), stops: true };
    if (caught.status === 404) return { text: m.backupMissing(), stops: true };
    return { text: retry.failed, stops: false };
  }
  const failure = caught as { stderr?: string; message?: string; cmd?: string };
  // A failed git carries its whole command, commit ids included, in its message;
  // only what git printed says what went wrong.
  const text =
    failure.cmd !== undefined ? (failure.stderr ?? "") : (failure.message ?? String(caught));
  if (/non-fast-forward|fetch first|\[rejected\]|stale info/i.test(text))
    return { text: m.backupMoved(), stops: true };
  if (/timed? ?out|timeout|SIGTERM|killed/i.test(text))
    return { text: retry.timedOut, stops: false };
  if (
    /not found|does not exist|does not appear to be a git repository|not a git repository/i.test(
      text,
    )
  )
    return { text: m.backupMissing(), stops: true };
  if (
    /403|permission denied|denied to|authentication failed|could not read username|publickey|protected branch|remote rejected/i.test(
      text,
    )
  )
    return { text: m.backupNoRights(), stops: true };
  return { text: retry.failed, stops: false };
}

export function backupFailure(caught: unknown): string {
  return classifyFailure(caught).text;
}
