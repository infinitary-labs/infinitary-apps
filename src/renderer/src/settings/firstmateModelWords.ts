import { isCustomApiProvider } from "@shared/customApi";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import { catalogEntry, catalogServesRole } from "@shared/providers";
import type { PiModelRefView } from "@shared/quota";

/** What the first mate's model picker offers and says, which the window's row (`GeneralTab.tsx`) and the phones' page (`phoneModelsPage.ts`) share. */

export function firstmateModelKey(model: PiModelRefView): string {
  return `${model.provider}/${model.id}`;
}

/** Provider catalog name and model id; never the raw provider id. */
export function firstmateModelOptionLabel(model: PiModelRefView): string {
  const name = isCustomApiProvider(model.provider)
    ? m.settingsGeneralCustomApi()
    : (catalogEntry(model.provider)?.name ?? model.provider);
  return `${name}${FACT_GAP}${model.id}`;
}

/**
 * The Firstmate picker uses the catalog's role gate; custom providers pass
 * it. A provider off for now lists no models, since the core runs none.
 */
export function firstmateModelChoices(models: readonly PiModelRefView[]): PiModelRefView[] {
  return models.filter((model) => catalogServesRole(model.provider, "firstmate"));
}

export function firstmatePinIsOffered(
  chosen: PiModelRefView | null,
  choices: readonly PiModelRefView[],
): boolean {
  if (!chosen) return true;
  const key = firstmateModelKey(chosen);
  return choices.some((model) => firstmateModelKey(model) === key);
}

/** Auto is empty string and always clears. A stranded pin stays selectable. */
export function nextFirstmateModel(
  value: string,
  chosen: PiModelRefView | null,
  choices: readonly PiModelRefView[],
): PiModelRefView | null {
  if (value === "") return null;
  const pool =
    chosen && !firstmatePinIsOffered(chosen, choices) ? [chosen, ...choices] : [...choices];
  return pool.find((model) => firstmateModelKey(model) === value) ?? null;
}

/** An unlisted model a subscription serves, as the by-name field offers it. */
export type ByNameModel = PiModelRefView & { label: string };

/**
 * The model the by-name field names: a typed or picked `provider/id` that
 * one of the offered unlisted models answers to, else nothing. A name no
 * subscription serves is never set.
 */
export function firstmateModelByName(
  value: string,
  byName: readonly ByNameModel[],
): PiModelRefView | null {
  const key = value.trim();
  const match = byName.find((model) => firstmateModelKey(model) === key);
  return match ? { provider: match.provider, id: match.id } : null;
}

export function firstmateSeatDescription(providerName?: string): string {
  return providerName
    ? m.settingsGeneralModelAccountDescription({ provider: providerName })
    : m.settingsGeneralModelDescription();
}
