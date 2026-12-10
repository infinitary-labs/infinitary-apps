import { afterEach, expect, it, vi } from "vitest";
import { useShellStore } from "./store";
import { card, resetShell, viewOfOlderHome } from "./storeTestKit";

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

// INA-4: a new view cannot send an immediate discard to a home without confirmation support.
it("does not discard a merge card on an older home", async () => {
  const act = vi.fn(async () => ({}));
  vi.stubGlobal("window", {
    infinitary: { cards: { act }, app: { healthcheck: async () => ({ changes: [] }) } },
  });
  useShellStore.setState({
    ...viewOfOlderHome,
    cards: [
      card({
        id: "choice",
        status: "ready",
        actions: [
          { id: "discard", label: "Discard", effect: { kind: "settle", mode: "discard" } },
          { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
        ],
      }),
    ],
    cardIndex: 0,
  });
  useShellStore.getState().setReplyDraft("choice", "Keep this draft");
  await useShellStore
    .getState()
    .actOnCard("choice", "discard", "chrome", undefined, async () => undefined);
  expect(act).not.toHaveBeenCalled();
  expect(useShellStore.getState().replyDrafts.choice).toBe("Keep this draft");
  expect(useShellStore.getState().cardActionErrors.choice).toContain("Update Infinitary");
});

it("sends the first discard press to a home that supports confirmation", async () => {
  const act = vi.fn(async () => ({ staysOpen: true, refusal: "Discard this task?" }));
  vi.stubGlobal("window", {
    infinitary: {
      cards: { act },
      app: { healthcheck: async () => ({ changes: ["card-nonsettling-receipt"] }) },
    },
  });
  useShellStore.setState({
    ...viewOfOlderHome,
    cards: [
      card({
        id: "choice",
        status: "ready",
        actions: [
          { id: "discard", label: "Discard", effect: { kind: "settle", mode: "discard" } },
          { id: "merge", label: "Merge", default: true, effect: { kind: "merge", after: "close" } },
        ],
      }),
    ],
    cardIndex: 0,
  });
  await useShellStore
    .getState()
    .actOnCard("choice", "discard", "chrome", undefined, async () => undefined);
  expect(act).toHaveBeenCalledOnce();
  expect(useShellStore.getState().cardActionErrors.choice).toBeUndefined();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetShell();
});
