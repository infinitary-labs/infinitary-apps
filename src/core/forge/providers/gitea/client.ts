import { settingFrom } from "@shared/envSettings";
import { forgePlace } from "@shared/forge";
import { notSignedInText } from "@shared/forges";
import { cutText } from "@shared/textCut";
import { API_RESPONSE_MAX_BYTES, fetchWithin, readBoundedText } from "../../api";
import { ForgeAllowanceSpent, ForgeError, type ForgeFailure } from "../../forge";

/** Gitea's REST API base over HTTPS (`/api/v1`); override is unpackaged-only. */
export function giteaApiBaseFor(
  host: string,
  options: { packaged: boolean; env?: NodeJS.ProcessEnv },
): string {
  const override = settingFrom(options.env ?? process.env, "GITEA_API_URL")?.trim();
  return !options.packaged && override ? override.replace(/\/+$/, "") : `https://${host}/api/v1`;
}

export type GiteaOptions = {
  token: () => Promise<string | undefined>;
  apiBaseUrl: string;
  fetch?: typeof fetch;
  onSignInRejected?: () => void;
};
export type Leaving<T, V> = (row: T) => { view: V; shown: string[] };
export type GiteaAnswer = { status: number; body: unknown; views: unknown[]; total: number | null };

const REQUEST_TIMEOUT_MS = 30_000;

export class GiteaClient {
  private readonly fetcher: typeof fetch;
  readonly place: string;
  constructor(
    readonly host: string,
    private readonly options: GiteaOptions,
  ) {
    this.fetcher = options.fetch ?? fetch;
    this.place = forgePlace({ kind: "gitea", host }) ?? host;
  }

  async get<T>(path: string): Promise<T> {
    return (await this.request(path)).body as T;
  }

  async getView<V>(path: string, leaving: Leaving<unknown, V>): Promise<V> {
    return (await this.request(path, leaving, "one")).views[0] as V;
  }

  /** Pages via `page`/`limit`, stopping at `X-Total-Count` or an empty page (Gitea may cap page sizes). */
  async list<V>(
    path: string,
    pages: number,
    limit: number,
    leaving: Leaving<unknown, V>,
  ): Promise<{ values: V[]; complete: boolean }> {
    const values: V[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= pages; page++) {
      const read = await this.request(`${path}${join}page=${page}&limit=${limit}`, leaving, "list");
      values.push(...(read.views as V[]));
      if (read.views.length === 0 || (read.total !== null && values.length >= read.total))
        return { values, complete: true };
    }
    return { values, complete: false };
  }

  async request(
    path: string,
    leaving?: Leaving<unknown, unknown>,
    shape?: "one" | "list",
  ): Promise<GiteaAnswer> {
    if (!path.startsWith("/"))
      throw new ForgeError("refused", `${this.place} was asked for a page outside its API.`, true);
    const token = await this.options.token();
    if (!token) throw new ForgeError("sign-in", notSignedInText(this.place, this.host), true);
    let response: Response;
    try {
      // i18n-exempt: HTTP headers, not words
      const headers = { Authorization: `token ${token}`, Accept: "application/json" };
      const url = `${this.options.apiBaseUrl}${path}`;
      response = await fetchWithin(this.fetcher, REQUEST_TIMEOUT_MS, this.place, url, {
        method: "GET",
        headers,
        redirect: "error",
      });
    } catch (caught) {
      if (caught instanceof ForgeError) throw caught;
      const msg = caught instanceof Error ? caught.message : String(caught);
      throw new ForgeError("transient", `could not reach ${this.place}: ${msg}`);
    }
    if (!response.ok) {
      const said = await this.refusalOf(response, token);
      // i18n-exempt: names the request in an error served to the crewmate
      const raw = `${this.place} answered ${response.status} to GET ${path.split("?")[0]}${said ? `: ${said}` : ""}`;
      const what = raw.replaceAll(token, "[removed]");
      const failure = giteaFailureOf(response.status);
      if (failure === "sign-in") this.options.onSignInRejected?.();
      const wait = Number(response.headers.get("retry-after"));
      if (response.status === 429 && Number.isFinite(wait) && wait > 0)
        throw new ForgeAllowanceSpent(Date.now() + wait * 1000, what);
      throw new ForgeError(failure, what);
    }
    const text = await readBoundedText(response, API_RESPONSE_MAX_BYTES, this.place);
    const unreadable = () =>
      new ForgeError("transient", `${this.place}'s answer could not be read.`);
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      throw unreadable();
    }
    if (shape && Array.isArray(parsed) !== (shape === "list")) throw unreadable();
    let views: unknown[] = [];
    if (leaving) {
      const checked = (Array.isArray(parsed) ? parsed : [parsed]).map(leaving);
      // Judge against the token this request sent, not a later rotated key.
      if (checked.some((row) => row.shown.some((v) => carriesKey(v, token))))
        throw new ForgeError(
          "refused",
          `${this.place} answered with the key in its data, so it was not used.`,
        );
      views = checked.map((row) => row.view);
    }
    const total = Number(response.headers.get("x-total-count") ?? Number.NaN);
    return {
      status: response.status,
      body: parsed,
      views,
      total: Number.isFinite(total) ? total : null,
    };
  }

  private async refusalOf(response: Response, token: string): Promise<string> {
    // Redact before cutting so truncation cannot expose part of a reflected token.
    const hide = (said: string) => {
      const plain = token ? said.replaceAll(token, "[removed]") : said;
      return carriesKey(plain, token) ? "[removed]" : plain;
    };
    const text = await readBoundedText(response, 16 * 1024, this.place).catch(() => "");
    try {
      const json = JSON.parse(text) as { message?: unknown };
      return typeof json.message === "string" ? cutText(hide(json.message), 300) : "";
    } catch {
      return cutText(hide(text.trim()), 200);
    }
  }
}

/** Whether text holds `token` as typed or percent-encoded, up to two decode rounds deep. */
export function carriesKey(text: string, token: string): boolean {
  if (!token) return false;
  let seen = text;
  for (let round = 0; round < 3; round++) {
    if (seen.includes(token)) return true;
    // Decode each ASCII escape individually so a malformed byte beside it cannot hide the key.
    const next = seen.replace(/%([0-7][0-9a-fA-F])/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
    if (next === seen) return false;
    seen = next;
  }
  return false;
}

export function giteaFailureOf(status: number): ForgeFailure {
  if (status === 401) return "sign-in";
  if (status === 403) return "permission";
  if (status === 404) return "not-found";
  if (status === 429 || status >= 500) return "transient";
  return "refused";
}
