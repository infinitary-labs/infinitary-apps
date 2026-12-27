import { cardSchema } from "@shared/cards";
import { PROTOCOL_VERSION } from "@shared/ipc";
import { describe, expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

describe("issue 958 card rows", () => {
  it("sends approval metadata to a reader with the change and keeps older strict readers working", async () => {
    const card = cardSchema.parse({
      id: "card-row",
      author: "crewmate",
      priority: 1,
      title: "Run the check?",
      meta: "",
      body: "<p>Run the check.</p>",
      actions: [{ id: "yes", label: "Run check" }],
      status: "ready",
      createdAt: 1,
      consents: [
        { kind: "allowance", action: "yes", covers: "Run the check", runsOneStoppedCall: false },
      ],
    });
    const at = await home({
      dispatch: (async (channel) => {
        if (channel === "inf:cards:places") return { places: [], rows: [card] };
        throw new Error("Unexpected request");
      }) as CoreDispatch,
    });
    const grant = await at.join();
    const old = await connectClient(grant, { protocolVersion: PROTOCOL_VERSION, changes: [] });
    const current = await connectClient(grant, {
      protocolVersion: PROTOCOL_VERSION,
      changes: ["card-offer-consents"],
    });
    try {
      const before = await old.invoke("inf:cards:places", []);
      const after = await current.invoke("inf:cards:places", []);
      expect(before.rows[0]).not.toHaveProperty("consents");
      expect(after.rows[0]?.consents).toEqual([
        { kind: "allowance", action: "yes", covers: "Run the check", runsOneStoppedCall: false },
      ]);
    } finally {
      await old.close();
      await current.close();
    }
  });
});
