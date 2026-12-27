import { describe, expect, it } from "vitest";
import { legacyCardSnapshot } from "./cardCompatibility";
import { withoutUnreadActions } from "./taskAllow";

describe("issue 958 approval metadata on compatible cards", () => {
  it("drops approval entries when a reader cannot see the matching action", () => {
    const card = {
      id: "card-consent",
      actions: [
        {
          id: "allow-task",
          label: "Allow for this task",
          effect: { kind: "request_write", integration: "task" },
        },
        { id: "decline", label: "Not now" },
      ],
      consents: [
        {
          kind: "allowance",
          action: "allow-task",
          covers: "Run the check",
          runsOneStoppedCall: false,
        },
      ],
    };
    const old = withoutUnreadActions(card, { taskAllow: false, keepGoing: true }) as typeof card;
    expect(old.actions.map((action) => action.id)).toEqual(["decline"]);
    expect(old.consents).toEqual([]);
  });

  it("omits the new field for old strict readers and filters removed restart actions", () => {
    const card = {
      id: "card-restart",
      actions: [
        { id: "restart", label: "Restart", effect: { kind: "host", op: "restart-fseventsd" } },
      ],
      consents: [
        {
          kind: "allowance",
          action: "restart",
          covers: "Restart the service",
          runsOneStoppedCall: false,
        },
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
    const [newer] = legacyCardSnapshot([card], { ...reads, consents: true }) as (typeof card)[];
    expect(newer?.actions).toEqual([]);
    expect(newer?.consents).toEqual([]);
  });
});
