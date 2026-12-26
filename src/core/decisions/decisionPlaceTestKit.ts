import { DECISION_MODEL_CATALOG } from "@shared/decisions";
import { decisionKeys } from "./decisionKeys";
import { JevDecisionModel } from "./jev/jevClient";
import { DecisionKeyStore } from "./jev/jevKeyStore";

/**
 * Jev as a place a kept secret can go, reached at `url`, for the give's own
 * tests: only `src/core/decisions/` may build its client or read its key.
 */
export function decisionPlace({
  secrets,
  settings,
  root,
  url,
}: Pick<Parameters<typeof decisionKeys>[0], "secrets" | "settings"> & {
  root: string;
  url: string;
}) {
  const [jev] = DECISION_MODEL_CATALOG;
  const create = (row: (typeof DECISION_MODEL_CATALOG)[number], key: string) =>
    new JevDecisionModel({ row: row as typeof jev, key: () => key, endpoint: url });
  let on = false;
  const keys = decisionKeys({
    secrets,
    files: new DecisionKeyStore(root),
    settings,
    endpoint: () => url,
    gives: {
      create,
      on: () => on,
      // i18n-exempt: the stand-in service's own words, never shown to a person
      shares: () => "Questions can include task details",
      given: () => {
        on = true;
      },
      replaced: () => {},
    },
  });
  return {
    /** One question asked with the key the model has now. */
    answers: async () =>
      keys.model(jev, create)?.decide(
        { purpose: "test", use: "kind" },
        { facts: { place: "hall" } },
        {
          door: {
            type: "choice",
            // i18n-exempt: a test question for the stand-in model, never shown to a person
            instructions: "Which way?",
            // i18n-exempt: a test question for the stand-in model, never shown to a person
            criteria: { left: "to the door", right: "away" },
            abstain: "unclear",
            version: "door1",
          },
        },
        new AbortController().signal,
      ),
  };
}
