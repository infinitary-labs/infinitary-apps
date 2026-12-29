import { azureOrganizationOf } from "@shared/azureRepos";
import { settingFrom } from "@shared/envSettings";
import { forgePlace } from "@shared/forge";
import { notSignedInText } from "@shared/forges";
import { API_RESPONSE_MAX_BYTES, fetchWithin } from "../../api";
import { ForgeError, type ForgeFailure } from "../../forge";
import { CallsHeld } from "../../hostCalls";

/**
 * Azure DevOps's REST API for one organization, `https://dev.azure.com/<org>`
 * (`docs/forge.md`, "Azure DevOps sign-in and projects"). The organization is
 * the sign-in host's name. The override is only for unpackaged test and
 * development runs, and names a server that answers under `/<org>/_apis`.
 */
export function azureApiBaseFor(
  host: string,
  options: { packaged: boolean; env?: NodeJS.ProcessEnv },
): string {
  const organization = azureOrganizationOf(host) ?? host;
  const override = settingFrom(options.env ?? process.env, "AZURE_DEVOPS_API_URL")?.trim();
  const base =
    !options.packaged && override ? override.replace(/\/+$/, "") : "https://dev.azure.com";
  return `${base}/${encodeURIComponent(organization)}`;
}

export type AzureOptions = {
  token: () => Promise<string | undefined>;
  apiBaseUrl: string;
  fetch?: typeof fetch;
  onSignInRejected?: () => void;
};

const REQUEST_TIMEOUT_MS = 30_000;
/** The API version every call names; 7.1 is the newest that is not a preview. */
export const AZURE_API_VERSION = "7.1";

/**
 * Reads with the person's personal access token as the password of a Basic
 * sign-in, with no redirects and no unbounded answers: the token goes to
 * this API alone. A refusal is typed by its status (`docs/forge.md`,
 * "Failures are typed"). Azure DevOps answers a token it does not accept
 * with a 203 sign-in page as often as with a 401, so a 203 is a refusal too.
 */
export class AzureClient {
  private readonly fetcher: typeof fetch;
  readonly place: string;
  constructor(
    readonly host: string,
    private readonly options: AzureOptions,
  ) {
    this.fetcher = options.fetch ?? fetch;
    this.place = forgePlace({ kind: "azure", host }) ?? host;
  }

  async get<T>(path: string): Promise<T> {
    const token = await this.options.token();
    if (!token) throw new ForgeError("sign-in", notSignedInText(this.place, this.host), true);
    const joined = `${path}${path.includes("?") ? "&" : "?"}api-version=${AZURE_API_VERSION}`;
    let response: Response;
    try {
      response = await fetchWithin(
        this.fetcher,
        REQUEST_TIMEOUT_MS,
        this.place,
        `${this.options.apiBaseUrl}${joined}`,
        {
          method: "GET",
          headers: {
            // i18n-exempt: an HTTP header value
            Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}`,
            Accept: "application/json",
          },
          redirect: "error",
        },
      );
    } catch (caught) {
      if (caught instanceof CallsHeld) throw caught;
      const message = caught instanceof Error ? caught.message : String(caught);
      throw new ForgeError("transient", `could not reach ${this.place}: ${message}`);
    }
    if (response.status === 401 || response.status === 203) this.options.onSignInRejected?.();
    if (!response.ok || response.status === 203)
      throw new ForgeError(
        failureOf(response.status),
        `${this.place} answered ${response.status} to GET ${path.split("?")[0]}`,
      );
    const text = await boundedText(response);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new ForgeError("refused", `${this.place}'s answer was not Azure DevOps's.`);
    }
  }
}

async function boundedText(response: Response): Promise<string> {
  const text = await response.text();
  if (text.length > API_RESPONSE_MAX_BYTES)
    throw new ForgeError("transient", "Azure DevOps's answer was too large to read.");
  return text;
}

function failureOf(status: number): ForgeFailure {
  if (status === 401 || status === 203) return "sign-in";
  if (status === 403) return "permission";
  if (status === 404) return "not-found";
  if (status === 429 || status >= 500) return "transient";
  return "refused";
}
