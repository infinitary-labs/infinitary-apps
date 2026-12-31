import { GITEA, serverHostName } from "@shared/forges";
import { ForgeError } from "../../forge";
import type { ForgeServer, ForgeWhoAmI } from "../../signIns";
import { GiteaClient } from "./client";

/** Oldest supported Gitea (`docs/forge.md`, "Gitea"); Gitea 28+ numbers past 1.26. */
export const GITEA_OLDEST = [1, 26] as const;

export function createGiteaServer(options: {
  apiBaseFor: (host: string) => string;
  fetch?: typeof fetch;
}): ForgeServer {
  return {
    ...GITEA,
    kind: "gitea",
    // Replaced with the verified account login on sign-in.
    gitUser: "gitea",
    signIn: (host) => ({
      host,
      name: serverHostName(host, GITEA),
      server: GITEA,
      whoAmI: (token) => giteaWhoAmI(host, token, options),
    }),
  };
}

const unavailable = (reason: string, status?: number): ForgeWhoAmI =>
  status === undefined
    ? { state: "unavailable", reason }
    : { state: "unavailable", reason, status };

async function giteaWhoAmI(
  host: string,
  token: string,
  options: { apiBaseFor: (host: string) => string; fetch?: typeof fetch },
): Promise<ForgeWhoAmI> {
  const client = new GiteaClient(host, {
    token: async () => token,
    apiBaseUrl: options.apiBaseFor(host),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  try {
    const about = await client.get<{ version?: unknown } | null>("/version");
    const version = typeof about?.version === "string" ? about.version : "";
    // i18n-exempt: sign-in log reasons, never shown
    if (!version) return unavailable("not Gitea", 200);
    // i18n-exempt: sign-in log reasons, never shown
    if (/gitea-\d|forgejo/i.test(version)) return unavailable("Forgejo is not supported", 200);
    if (!giteaVersionAtLeast(version, GITEA_OLDEST))
      // i18n-exempt: sign-in log reasons, never shown
      return unavailable(`Gitea is older than ${GITEA_OLDEST.join(".")}`, 200);
    const user = await client.get<{ id?: unknown; login?: unknown } | null>("/user");
    const login = typeof user?.login === "string" ? user.login : "";
    // Refuse a server echoing the key as the login before storing it in views or gitUser.
    if (!/^[\w.-]+$/.test(login) || login.includes(token))
      // i18n-exempt: sign-in log reasons, never shown
      return unavailable("unreadable answer", 200);
    const id =
      typeof user?.id === "number" && Number.isSafeInteger(user.id) && user.id > 0
        ? String(user.id)
        : undefined;
    return { state: "ok", login, ...(id ? { user: id } : {}), status: 200, gitUser: login };
  } catch (caught) {
    if (caught instanceof ForgeError) {
      if (caught.failure === "sign-in") return { state: "rejected", status: 401 };
      if (caught.failure === "permission") return unavailable("403", 403);
      if (caught.failure === "not-found") return unavailable("404", 404);
      if (caught.failure === "refused") return unavailable("refused", 400);
    }
    // i18n-exempt: sign-in log reasons, never shown
    return unavailable("could not reach host");
  }
}

export function giteaVersionAtLeast(version: string, oldest: readonly [number, number]): boolean {
  const shape = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:[-+][0-9A-Za-z.-]+)?$/.exec(version);
  if (!shape) return false;
  const [major, minor] = [Number(shape[1]), Number(shape[2])];
  return major !== oldest[0] ? major > oldest[0] : minor >= oldest[1];
}
