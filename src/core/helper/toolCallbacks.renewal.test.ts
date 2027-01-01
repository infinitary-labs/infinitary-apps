/**
 * A computer that runs work offers a fresh conversation only to a home that
 * can answer it (issue #547, "Option to continue in a fresh conversation
 * instead of summarizing"): an older home has no
 * handler, so its crewmate there gets no tool.
 */
import { expect, it } from "vitest";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import { toolCallbacks } from "./toolCallbacks";

/** The tools' callbacks as a crewmate here holds them for a home with these changes. */
function heldFor(changes: readonly string[]) {
  const asks = { task: "task-1", call: async () => ({}), withDeadline: async () => "" };
  const folders = { work: "w", temp: "t", cards: "c", cardBodies: "b", evidence: "e" };
  return toolCallbacks(
    asks as unknown as Parameters<typeof toolCallbacks>[0],
    folders as Parameters<typeof toolCallbacks>[1],
    { homeChanges: () => changes } as unknown as Parameters<typeof toolCallbacks>[2],
  );
}

it("serves the ask for a fresh conversation to a home that lists it", () => {
  expect(heldFor(CONTRACT_CHANGES.names).onRenewConversation).toBeTypeOf("function");
});

it("serves none to an older home", () => {
  const older = CONTRACT_CHANGES.names.filter((name) => name !== "crew-renewal");

  expect(heldFor(older).onRenewConversation).toBeUndefined();
});
