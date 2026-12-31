import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * The first mate's card for a task that waits for an Azure DevOps organization
 * the app has no sign-in for (docs/forge.md, "Azure DevOps sign-in and
 * projects"): asked with `AZURE_CARD_MARKER`, it emits a card whose action
 * opens Settings with that organization's sign-in. Hermetic replay of the
 * card's effect, not a claim that a live model words it so.
 */
export const AZURE_CARD_MARKER = "a task waits for my azure devops sign-in";
export const AZURE_CARD_TITLE = "Sign in to dev.azure.com/contoso to continue";
export const AZURE_CARD_BUTTON = "Sign in to dev.azure.com/contoso";
const DONE = "The card is up.";

export const azureSignInCard: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, latestUserTail }) => {
    if (!isFirstmate || !wantsStream || !latestUserTail.includes(AZURE_CARD_MARKER))
      return undefined;
    if (sinceLastUser(body).results.length > 0) return { text: DONE };
    return {
      calls: [
        {
          name: "emit_card",
          args: {
            id: "azure-sign-in",
            title: AZURE_CARD_TITLE,
            body: "<p>The task reads a repository there.</p>",
            actions: [
              {
                id: "sign-in",
                label: AZURE_CARD_BUTTON,
                default: true,
                effect: { kind: "open", target: "projects", sign_in: "contoso.visualstudio.com" },
              },
              { id: "later", label: "Not now" },
            ],
          },
        },
      ],
    };
  };
