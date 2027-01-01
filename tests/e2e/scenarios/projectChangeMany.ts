import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/** The first mate proposes one setting change for several projects in one call. */
export const PROJECT_CHANGE_MANY_MARKER = "let these projects merge on their own";
const DONE = "The card is up.";

export const projectChangeMany = (repoIds: readonly string[]): Scenario => {
  return () =>
    ({ body, isFirstmate, wantsStream, latestUserTail }) => {
      if (!isFirstmate || !wantsStream || !latestUserTail.includes(PROJECT_CHANGE_MANY_MARKER))
        return undefined;
      if (sinceLastUser(body).results.length > 0) return { text: DONE };
      return {
        calls: [
          {
            name: "app_change",
            args: {
              action: "project-settings",
              value: { repoIds: [...repoIds], changes: { autonomy: true } },
              evidence: PROJECT_CHANGE_MANY_MARKER,
            },
          },
        ],
      };
    };
};
