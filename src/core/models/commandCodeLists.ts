import type { ManagedAuth } from "../quota/auth";
import {
  ACCOUNT_LIST_LIMIT_BYTES,
  type PiListReaderOptions,
  readPiAccountList,
} from "./piAccountLists";
import type { CatalogReader, ServedModel } from "./servedModels";

/**
 * Command Code's own model list for the account, from the Provider API's
 * public `GET https://api.commandcode.ai/provider/v1/models` answer:
 * `{ data: [{ id, name, context_length, supported_endpoints }] }`. Pi's
 * catalog ships the same model ids as its fallback; this read narrows the
 * account to what Command Code lists now, behind the shared safety rail, and
 * leaves the shipped catalog serving when it fails.
 */
export const COMMAND_CODE_MODELS_URL = "https://api.commandcode.ai/provider/v1/models";

export function parseCommandCodeModelList(body: unknown): ServedModel[] | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) return undefined;
  const out: ServedModel[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
    const row = entry as { id?: unknown; name?: unknown };
    if (typeof row.id !== "string" || !row.id) return undefined;
    out.push({
      id: row.id,
      ...(typeof row.name === "string" && row.name ? { name: row.name } : {}),
    });
  }
  return out;
}

export function commandCodeListReader(options: PiListReaderOptions): CatalogReader {
  return (account) =>
    readPiAccountList(options, account.accountId, (auth: ManagedAuth) => ({
      url: options.url ?? COMMAND_CODE_MODELS_URL,
      headers: {
        Accept: "application/json",
        ...(auth.apiKey ? { Authorization: `Bearer ${auth.apiKey}` } : {}), // i18n-exempt: an Authorization header, never shown
      },
      parse: parseCommandCodeModelList,
      limitBytes: ACCOUNT_LIST_LIMIT_BYTES,
    }));
}
