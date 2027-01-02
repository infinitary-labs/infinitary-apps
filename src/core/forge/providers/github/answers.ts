import { type ForgeApiResponse, gatewayAnswerBytes } from "../../api";
import { ForgeError, ForgeMovedError } from "../../forge";
import { retryAfterSecondsOf } from "./failures";

/** The gateway's answer from GitHub's response, given its body: what its headers say of limits, polling, pages and single sign-on. */
export function answerOfResponse(response: Response): (body: string) => ForgeApiResponse {
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  const limit = Number(response.headers.get("x-ratelimit-limit"));
  const poll = Number(response.headers.get("x-poll-interval"));
  const sso = response.headers.get("x-github-sso");
  return (body) => ({
    status: response.status,
    requestId: response.headers.get("x-github-request-id"),
    rateLimit:
      remaining === null
        ? null
        : {
            remaining: Number(remaining),
            resetAt:
              Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null,
            ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}),
          },
    retryAfterSeconds: retryAfterSecondsOf(response.headers.get("retry-after"), Date.now()),
    ...(Number.isFinite(poll) && poll > 0 ? { pollIntervalSeconds: poll } : {}),
    link: response.headers.get("link"),
    ...(sso ? { sso } : {}),
    body,
  });
}

/** Every status answers. A redirect is refused, and the answer stays within the JSON cap. */
export async function readGitHubAnswer(
  response: Response,
  base: string,
  onSignInRejected: (() => void) | undefined,
): Promise<ForgeApiResponse> {
  if (response.status === 401) onSignInRejected?.();
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    const moved = movedPath(base, response.headers.get("location"));
    // i18n-exempt: the forge's gateway refusal, returned to the calling tool
    const message = "GitHub answered with a redirect, which the gateway does not follow.";
    if (moved) throw new ForgeMovedError(message, moved);
    throw new ForgeError("refused", message);
  }
  const answerOf = answerOfResponse(response);
  return answerOf(new TextDecoder().decode(await gatewayAnswerBytes(response, answerOf)));
}

/**
 * Where a redirect points, relative to the API, when it names a repository
 * by its number on this same API: how GitHub answers the address of a
 * repository that moved. Any other redirect is undefined.
 */
function movedPath(baseUrl: string, location: string | null): string | undefined {
  if (!location) return undefined;
  const base = new URL(baseUrl);
  let url: URL;
  try {
    url = new URL(location, `${baseUrl}/`);
  } catch {
    return undefined;
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  if (url.origin !== base.origin || !url.pathname.startsWith(`${prefix}/repositories/`))
    return undefined;
  const path = `${url.pathname.slice(prefix.length)}${url.search}`;
  return /^\/repositories\/\d+(\/|$|\?)/.test(path) ? path : undefined;
}
