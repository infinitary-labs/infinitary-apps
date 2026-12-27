import { describe, expect, it } from "vitest";
import { legacyCardSnapshot } from "./cardCompatibility";

describe("issue 958 approval metadata on compatible cards", () => {
  it("omits the field for an older strict reader", () => {
    const card = {
      id: "card-consent",
      actions: [{ id: "yes", label: "Run the check" }],
      consents: [
        { kind: "allowance", action: "yes", covers: "Run the check", runsOneStoppedCall: false },
      ],
    };
    const reads = {
      updates: true,
      ended: true,
      annotations: true,
      files: true,
      fileOrigins: true,
      through: true,
      skipped: true,
      places: true,
      liveReads: true,
      answeredByCrewmate: true,
      sent: true,
    };
    const [old] = legacyCardSnapshot([card], reads) as (typeof card)[];
    expect(old).not.toHaveProperty("consents");
    const [current] = legacyCardSnapshot([card], { ...reads, consents: true }) as (typeof card)[];
    expect(current?.consents).toEqual(card.consents);
  });
});
