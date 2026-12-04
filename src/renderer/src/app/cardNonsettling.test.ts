import { afterEach, expect, it, vi } from "vitest";
import { useShellStore } from "./store";
import { card, resetShell } from "./storeTestKit";

// INA-4: the first Discard press opens a confirmation without taking the original draft.
it("keeps the card and its field when the host returns a non-settling receipt", async () => {
  const act = vi.fn(async () => ({ staysOpen: true, refusal: "Discard this task?" }));
  vi.stubGlobal("window", { infinitary: { cards: { act } } });
  const note = {
    start: 0,
    key: "p:0",
    kind: "paragraph" as const,
    excerpt: "Choose.",
    comment: "Keep this note",
    line: 1,
  };
  const answers = [{ name: "environment", values: ["desktop"], changed: true }];
  useShellStore.setState({
    cards: [
      card({
        id: "choice",
        status: "ready",
        actions: [{ id: "discard", label: "Discard" }],
        body: "Choose.",
      }),
    ],
    cardIndex: 0,
    records: [],
    replyNotes: { choice: [note] },
  });
  useShellStore.getState().setReplyDraft("choice", "Keep this draft");
  await useShellStore.getState().actOnCard("choice", "discard", "chrome", undefined, async () => ({
    of: 1,
    answered: 1,
    changed: 1,
    picked: 1,
    answers,
  }));
  expect(act).toHaveBeenCalledWith(
    "choice",
    "discard",
    "chrome",
    expect.objectContaining({ notes: [note], answers: expect.arrayContaining(answers) }),
    expect.anything(),
  );
  expect(useShellStore.getState().replyDrafts.choice).toBe("Keep this draft");
  expect(useShellStore.getState().replyNotes.choice).toEqual([note]);
  expect(useShellStore.getState().cardActionErrors.choice).toBeUndefined();
  expect(useShellStore.getState().cards.map((entry) => entry.id)).toContain("choice");
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});
