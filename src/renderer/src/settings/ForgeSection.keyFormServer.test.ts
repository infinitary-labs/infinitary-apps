import { AZURE, type ForgesView, GITHUB_ENTERPRISE, GITLAB } from "@shared/forges";
import { describe, expect, it } from "vitest";
import { keyFormServer } from "./ForgeSection";

/**
 * A task's card "Sign in to dev.azure.com/contoso", pressed with no sign-in on
 * file, opens the key form for Azure DevOps (review of the Azure DevOps
 * sign-in pull request, item 1). The view is what a window reads: Azure
 * organizations are left out of `hosts`, and a server of the person's own is
 * listed first.
 */
const WINDOW_VIEW: ForgesView = {
  signIns: [],
  hosts: [{ host: "gitlab.com", name: "GitLab", server: GITLAB }],
  servers: [GITHUB_ENTERPRISE, GITLAB, AZURE],
  flow: null,
  ended: null,
};

describe("the server a card's sign-in opens the key form for", () => {
  it("is Azure DevOps for an organization the window's view does not list", () => {
    expect(keyFormServer("contoso.visualstudio.com", WINDOW_VIEW)).toEqual(AZURE);
  });

  it("is the server the view lists for a host it knows", () => {
    expect(keyFormServer("gitlab.com", WINDOW_VIEW)).toEqual(GITLAB);
  });

  it("is the first server for a host of the person's own it does not know", () => {
    expect(keyFormServer("code.example.com", WINDOW_VIEW)).toEqual(GITHUB_ENTERPRISE);
  });
});
