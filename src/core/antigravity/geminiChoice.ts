import * as m from "@shared/i18n/messages.generated";
import type { ModelChoice, OfferedModel } from "../acp/acpReading";

/**
 * Orchestrator models pair a planner and executor inside Antigravity's own
 * `/model` picker, which Infinitary cannot reach, and work only inside
 * Antigravity.
 */
export function isOrchestratorModel(model: OfferedModel): boolean {
  return /orchestrator/i.test(model.id) || /orchestrator/i.test(model.name);
}

/**
 * Infinitary offers Gemini models only (INF-3776, kept by INF-7957), leaving
 * out Antigravity's Orchestrator pairings (INF-9508): Google's ACP page
 * offers its other models only to the editors it lists, and Orchestrator
 * models work only inside Antigravity.
 */
export function isOfferedAntigravityModel(model: OfferedModel): boolean {
  return (/gemini/i.test(model.id) || /gemini/i.test(model.name)) && !isOrchestratorModel(model);
}

/** The refusal words when a session is asked for, or moved to, an unsupported model. */
export function antigravityModelRefusal(model: OfferedModel): string {
  return isOrchestratorModel(model)
    ? m.accountsAntigravityOrchestrator({ model: model.name })
    : m.accountsAntigravityNotGemini({ model: model.name });
}

/**
 * The Gemini model a session runs on: the one asked for, which must be an
 * offered Gemini model (never an Orchestrator), else the program's current
 * one when it passes, else the first offered one that passes. A string is
 * the refusal's words.
 */
export function chooseGeminiModel(
  choice: ModelChoice,
  wanted: string | undefined,
): OfferedModel | string {
  // A program that lists nothing offers only its own model.
  const own = choice.offered.length === 0;
  const offered = own
    ? choice.current
      ? [{ id: choice.current, name: choice.current }]
      : []
    : choice.offered;
  if (offered.length === 0) return m.accountsAntigravityNoModel();
  const gemini = offered.filter(isOfferedAntigravityModel);
  if (wanted !== undefined) {
    const found = gemini.find((model) => model.id === wanted);
    if (found) return found;
    const named = offered.find((model) => model.id === wanted);
    if (named) return antigravityModelRefusal(named);
    if (isOrchestratorModel({ id: wanted, name: wanted })) {
      return m.accountsAntigravityOrchestrator({ model: wanted });
    }
    return m.accountsAntigravityModelNotOffered({ model: wanted });
  }
  const current = gemini.find((model) => model.id === choice.current);
  if (current) return current;
  if (gemini[0]) return gemini[0];
  return own && offered[0] ? antigravityModelRefusal(offered[0]) : m.accountsAntigravityNoGemini();
}
