import { describe, expect, it } from "vitest";
import { type CaptainConnection, captainAxi } from "./captainCommands";
import { parseAxiArguments } from "./cli";

describe("issue 958 card show", () => {
  it("prints recorded approvals and distinguishes an older home", async () => {
    const consent = {
      kind: "allowance",
      action: "yes",
      covers: "Run the sign-in check against the account",
      runsOneStoppedCall: false,
    };
    const show = async (consents?: (typeof consent)[]) => {
      const connection = {
        call: async (_command, _op, input) => {
          const { channel } = input as { channel: string };
          const values: Record<string, unknown> = {
            "inf:cards:list": [
              {
                id: "card-approval",
                title: "Run the check?",
                body: "<p>Run the check.</p>",
                actions: [{ id: "yes", label: "Run check" }],
                ...(consents === undefined ? {} : { consents }),
              },
            ],
            "inf:tasks:board": { tasks: [], projects: [] },
            "inf:cards:places": { places: [], rows: [] },
            "inf:cards:thread": { messages: [] },
          };
          return { kind: "answer", answer: { data: { value: values[channel] } } };
        },
      } as CaptainConnection;
      const card = captainAxi("0.0.0", async () => connection).commands.card;
      if (!card) throw new Error("Card command unavailable");
      const result = await card.run(
        parseAxiArguments(["show", "card-approval", "--json"], card.flags),
        connection,
      );
      if (typeof result !== "string") throw new Error("Expected JSON output");
      return JSON.parse(result);
    };
    expect((await show([consent])).consents).toEqual([consent]);
    expect((await show([])).consents).toEqual([]);
    expect(await show()).not.toHaveProperty("consents");
  });
});
