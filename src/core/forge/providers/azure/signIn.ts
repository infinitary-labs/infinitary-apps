import { azureOrganizationOf } from "@shared/azureRepos";
import { AZURE, serverHostName } from "@shared/forges";
import { ForgeError } from "../../forge";
import type { ForgeServer, ForgeWhoAmI } from "../../signIns";
import { AzureClient } from "./client";

/** The user name git sends with a personal access token, which Azure DevOps reads as no name at all. */
export const AZURE_GIT_USER = "infinitary";

/** A personal access token: letters and digits only, 84 of them since July 2024 and 52 before. */
const AZURE_KEY = /^[A-Za-z0-9]{20,128}$/;

/**
 * Azure DevOps by personal access token, one organization per sign-in
 * (`docs/forge.md`, "Azure DevOps sign-in and projects"). The host is the
 * organization's `<org>.visualstudio.com` name whichever address the person
 * typed (`@shared/azureRepos`).
 */
export function createAzureServer(options: {
  apiBaseFor: (host: string) => string;
  fetch?: typeof fetch;
}): ForgeServer {
  return {
    ...AZURE,
    kind: "azure",
    gitUser: AZURE_GIT_USER,
    keyPattern: AZURE_KEY,
    apiBaseFor: options.apiBaseFor,
    signIn: (host) => ({
      host,
      name: serverHostName(host, AZURE),
      server: AZURE,
      whoAmI: (token) => whoAmI(host, token, options),
    }),
  };
}

/** connectionData is a preview resource: Azure DevOps answers a plain 7.1 with 400. */
const CONNECTION_DATA_VERSION = "7.1-preview.1";
const ANONYMOUS_USER = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

/**
 * Who a token is: the organization's connection data names the signed-in
 * user. An address that names no organization, or an answer that is not
 * Azure DevOps's connection data, reads as not this kind of server.
 */
async function whoAmI(
  host: string,
  token: string,
  options: { apiBaseFor: (host: string) => string; fetch?: typeof fetch },
): Promise<ForgeWhoAmI> {
  // i18n-exempt: a reason for the sign-in log, never shown to a person
  if (!azureOrganizationOf(host)) return { state: "unavailable", reason: "no organization" };
  const client = new AzureClient(host, {
    token: async () => token,
    apiBaseUrl: options.apiBaseFor(host),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  try {
    const data = await client.get<{
      authenticatedUser?: { id?: unknown; providerDisplayName?: unknown };
    } | null>("/_apis/connectionData", CONNECTION_DATA_VERSION);
    const user = data?.authenticatedUser;
    const name =
      typeof user?.providerDisplayName === "string" ? user.providerDisplayName.trim() : "";
    // An organization that allows public projects answers a token it does not accept with this user.
    if (user?.id === ANONYMOUS_USER) return { state: "rejected", status: 401 };
    if (!name || typeof user?.id !== "string")
      // i18n-exempt: a reason for the sign-in log, never shown to a person
      return { state: "unavailable", reason: "not Azure DevOps", status: 200 };
    return { state: "ok", login: name, status: 200, user: user.id };
  } catch (caught) {
    if (caught instanceof ForgeError) {
      if (caught.failure === "sign-in") return { state: "rejected", status: 401 };
      if (caught.failure === "permission")
        return { state: "unavailable", reason: "403", status: 403 };
      if (caught.failure === "not-found")
        return { state: "unavailable", reason: "404", status: 404 };
      if (caught.failure === "refused")
        // i18n-exempt: a reason for the sign-in log, never shown to a person
        return { state: "unavailable", reason: "not Azure DevOps", status: 200 };
    }
    // i18n-exempt: a reason for the sign-in log, never shown to a person
    return { state: "unavailable", reason: "could not reach host" };
  }
}
