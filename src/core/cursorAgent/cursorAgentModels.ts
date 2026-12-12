import { CURSOR_AGENT_PROVIDER_ID } from "@shared/cursorAgent";
import type { OfferedModel } from "../acp/acpReading";
import type { CatalogReader, ServedModel } from "../models/servedModels";

/**
 * The models a Cursor account serves until its first session names the
 * models Grok Build offers that sign-in (docs/cursor-agent-client.md,
 * "The model list"): a few of each family Cursor's plan carries, and the
 * four Gemini 4 models, GPT-6.1 Terra, GPT-6.3 Astra, GPT-6 Luna and Claude
 * Fable 5.2, by the ids and names the program gave in its answer of December 2026. A model
 * Cursor stops offering is refused at the account's first session, which
 * then hands over the program's own list.
 */
export const CURSOR_AGENT_MODELS: ReadonlyArray<{ id: string; name: string }> = [
  // i18n-exempt: models' own names
  { id: "claude-fable-5-2", name: "Claude Fable 5.2" },
  // i18n-exempt: models' own names
  { id: "claude-opus-5-5", name: "Claude Opus 5.5" },
  // i18n-exempt: models' own names
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  // i18n-exempt: models' own names
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
  // i18n-exempt: models' own names
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
  // i18n-exempt: models' own names
  { id: "gpt-6-luna", name: "GPT-6 Luna" },
  // i18n-exempt: models' own names
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
  // i18n-exempt: models' own names
  { id: "gemini-4-neon", name: "Gemini 4 Neon" },
  // i18n-exempt: models' own names
  { id: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  // i18n-exempt: models' own names
  { id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
  // i18n-exempt: models' own names
  { id: "gemini-4-argon", name: "Gemini 4 Argon" },
  // i18n-exempt: models' own names
  { id: "grok-4.7", name: "Grok 4.7" },
  // i18n-exempt: models' own names
  { id: "composer-2.5", name: "Composer 2.5" },
  // i18n-exempt: models' own names
  { id: "kimi-k3", name: "Kimi K3" },
  // i18n-exempt: models' own names
  { id: "glm-5p3", name: "GLM 5.3" },
];

/**
 * The program's own choice of model for each turn, which names no model a
 * person could place, so it is never served.
 */
const PROGRAMS_OWN_CHOICE = "default";

/** Whether a model the program offers is one a crewmate may be placed on. */
export function isServedCursorAgentModel(model: OfferedModel): boolean {
  return model.id !== PROGRAMS_OWN_CHOICE;
}

/** Availability contributed by a connected Cursor account, each model by its name. */
export function cursorAgentAvailableModels(): { provider: string; id: string; name: string }[] {
  return CURSOR_AGENT_MODELS.map((model) => ({
    provider: CURSOR_AGENT_PROVIDER_ID,
    id: model.id,
    name: model.name,
  }));
}

/**
 * The models the program last offered each account. A session hands them
 * over when its conversation opens, so the list is the program's own answer
 * on that sign-in; nothing asks the program with no conversation.
 */
export class CursorAgentOffers {
  private readonly offered = new Map<string, ServedModel[]>();

  /** Keeps what a session saw; true when it changed what the account offers. */
  note(accountId: string, models: readonly OfferedModel[]): boolean {
    const served = models
      .filter(isServedCursorAgentModel)
      .map((model) => ({ id: model.id, name: model.name }));
    if (served.length === 0) return false;
    const before = this.offered.get(accountId);
    if (before && sameModels(before, served)) return false;
    this.offered.set(accountId, served);
    return true;
  }

  /** The runtime read: the last list a session named, else nothing to read yet. */
  reader(): CatalogReader {
    return async ({ accountId }) => {
      const models = this.offered.get(accountId);
      return models ? { status: "ok", models: [...models] } : { status: "skipped" };
    };
  }
}

function sameModels(a: readonly ServedModel[], b: readonly ServedModel[]): boolean {
  return a.length === b.length && a.every((model, index) => model.id === b[index]?.id);
}
