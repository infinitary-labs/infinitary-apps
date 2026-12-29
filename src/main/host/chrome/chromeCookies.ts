import type { HostBrowserCookies, HostCookie } from "@core/host";
import { cookieUrl } from "../pageProtocol";
import type { CdpPipe } from "./cdpPipe";

/** A cookie as Chrome's `Storage.getCookies` gives it. */
export type CdpCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
  sameSite?: "Strict" | "Lax" | "None";
  priority?: string;
  sourceScheme?: string;
  sourcePort?: number;
  partitionKey?: HostCookie["partitionKey"];
  partitionKeyOpaque?: boolean;
};

const SAME_SITE_IN = { Strict: "strict", Lax: "lax", None: "no_restriction" } as const;
// i18n-exempt: Chrome's own SameSite names
const SAME_SITE_OUT = { strict: "Strict", lax: "Lax", no_restriction: "None" } as const;

/** A cookie as Chrome reads it, in the core's terms. */
export function hostCookie(cookie: CdpCookie): HostCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: !cookie.domain.startsWith("."),
    path: cookie.path || "/",
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    ...(cookie.session || cookie.expires < 0 ? {} : { expirationDate: cookie.expires }),
    sameSite: cookie.sameSite ? SAME_SITE_IN[cookie.sameSite] : "unspecified",
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
  };
}

/**
 * The cookies a Chrome holds only for its session, which go with it when it
 * stops. A cookie in a partition Chrome cannot name, such as a credentialless
 * frame's, is left out: it carries `partitionKeyOpaque` and no `partitionKey`,
 * so written back it would land in the site's own jar and take the place of
 * the site's cookie of the same name. Chrome 159 gives that field as `false`
 * for such a frame, so its presence is what counts.
 */
export function sessionCookies(cookies: readonly CdpCookie[]): CdpCookie[] {
  return cookies.filter(
    (cookie) => (cookie.session || cookie.expires < 0) && !("partitionKeyOpaque" in cookie),
  );
}

/**
 * A cookie Chrome read, written back as it was: its partition, and its
 * priority and the scheme and port that set it too, which the core's terms
 * leave out. With no expiry it stays a cookie for the session.
 */
export function carriedCookie(cookie: CdpCookie): Record<string, unknown> {
  return {
    name: cookie.name,
    value: cookie.value,
    url: cookieUrl(hostCookie(cookie)),
    ...(cookie.domain.startsWith(".") ? { domain: cookie.domain } : {}),
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
    ...(cookie.priority ? { priority: cookie.priority } : {}),
    ...(cookie.sourceScheme ? { sourceScheme: cookie.sourceScheme } : {}),
    ...(cookie.sourcePort === undefined ? {} : { sourcePort: cookie.sourcePort }),
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
  };
}

/**
 * A Chrome context's cookies (docs/task-browser.md, "Signed-in sites"), read
 * whole, written and removed as the core asks: every page of the browser
 * shares them. A cookie for one name is written without a domain, so it
 * stays that name's alone. A cookie Chrome will not take is skipped; a
 * write that takes none fails.
 */
export function contextCookies(
  pipe: CdpPipe,
  browserContextId: string | undefined,
): HostBrowserCookies {
  return {
    all: async () => {
      const { cookies } = await pipe.send<{ cookies: CdpCookie[] }>("Storage.getCookies", {
        browserContextId,
      });
      return cookies.map(hostCookie);
    },
    set: async (cookies) => {
      let taken = 0;
      for (const cookie of cookies) {
        try {
          await pipe.send("Storage.setCookies", {
            browserContextId,
            cookies: [
              {
                name: cookie.name,
                value: cookie.value,
                ...(cookie.hostOnly
                  ? { url: cookieUrl(cookie) }
                  : { domain: cookie.domain, url: cookieUrl(cookie) }),
                path: cookie.path,
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                ...(cookie.expirationDate === undefined ? {} : { expires: cookie.expirationDate }),
                ...(cookie.sameSite === "unspecified"
                  ? {}
                  : { sameSite: SAME_SITE_OUT[cookie.sameSite] }),
                ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
              },
            ],
          });
          taken += 1;
        } catch {
          // Chrome refused this one; the site may still take the rest.
        }
      }
      if (cookies.length > 0 && taken === 0) throw new Error("the browser took none of them");
    },
    remove: async (cookies) => {
      for (const cookie of cookies) {
        // A cookie written again as already expired is gone, in the partition the write names alone.
        await pipe
          .send("Storage.setCookies", {
            browserContextId,
            cookies: [
              {
                name: cookie.name,
                value: "",
                ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
                url: cookieUrl(cookie),
                path: cookie.path,
                secure: cookie.secure,
                httpOnly: cookie.httpOnly,
                expires: 1,
                ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
              },
            ],
          })
          .catch(() => undefined);
      }
    },
  };
}
