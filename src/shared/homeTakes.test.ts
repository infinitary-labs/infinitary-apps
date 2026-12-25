import { contractChange } from "@core/connection/contractChanges";
import { describe, expect, it } from "vitest";
import { HOME_TAKES_BY_NAME, homeTakes } from "./homeTakes";

// The careful review of the browser door (its browser-page-reads-as-older-first-mate finding): a
// computer's window and a browser's page read what their home takes in this one place.
describe("everything a view's home takes", () => {
  it("names only changes the contract has", () => {
    for (const name of Object.values(HOME_TAKES_BY_NAME))
      expect(() => contractChange(name), name).not.toThrow();
  });

  it("holds each named fact exactly when the welcome lists its change", () => {
    expect(homeTakes(null, null)).toEqual({});
    for (const [fact, name] of Object.entries(HOME_TAKES_BY_NAME))
      expect(homeTakes(null, [name]), name).toEqual({ [fact]: true });
  });

  it("holds the update facts and the cards' facts beside them", () => {
    expect(homeTakes(null, ["home-update", "home-update-check", "review-model-menu"])).toEqual({
      homeUpdates: true,
      homeUpdateChecks: true,
      reviewModelMenu: true,
    });
  });
});
