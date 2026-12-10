import { type ComputerSignIns, computerSignInsSchema } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import { openInMemoryDatabase } from "../storage/db";
import { SettingsStore } from "../storage/settingsStore";
import {
  modelAddedLead,
  modelAddedNote,
  modelGoneLead,
  modelGoneNote,
  reconcileModelNews,
} from "./modelNews";
import { ModelSlots } from "./modelSlots";

describe("model news", () => {
  it("says where a new model went, or that it stays off", () => {
    expect(modelAddedNote("Claude", "claude-sonnet-5-6", ["high", "medium"])).toBe(
      "Claude added claude-sonnet-5-6 to high and medium.",
    );
    expect(modelAddedNote("Claude", "claude-sonnet-5-6", [])).toBe(
      "Claude added claude-sonnet-5-6 - it stays off until you place it in a slot.",
    );
    expect(modelAddedLead("Claude")).toBe("Claude added ");
  });

  it("says a model left, and the levels it was in", () => {
    expect(modelGoneNote("Claude", "claude-opus-4-8", ["low"])).toBe(
      "Claude no longer serves claude-opus-4-8 - it was in low.",
    );
    expect(modelGoneNote("Claude", "Claude Opus 4.8", [])).toBe(
      "Claude no longer serves Claude Opus 4.8.",
    );
    expect(modelGoneLead("Claude")).toBe("Claude no longer serves ");
  });
});

// INF-11366's plan, part 2 (gap 11): a model leaving an account on a
// computer that runs work is said as one leaving the home's own, from a
// list that computer marks read, and never from one it does not.
describe("model news over every computer's accounts", () => {
  const MAC_MINI = "dev-mac-mini";
  const said = (ids: readonly string[], read: boolean | undefined): ComputerSignIns =>
    computerSignInsSchema.parse({
      providers: [],
      accounts: [
        {
          id: "acct-grok-there",
          providerId: "xai",
          kind: "api_key",
          label: "team",
          enabled: true,
          connected: true,
          pinned: false,
          createdAt: Date.parse("2026-11-02T09:00:00.000Z"),
        },
      ],
      quota: null,
      served: [
        {
          accountId: "acct-grok-there",
          models: ids.map((id) => ({ provider: "xai", id })),
          ...(read === undefined ? {} : { read }),
        },
      ],
    });
  const world = () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    const slots = new ModelSlots({
      settings,
      accounts: () => [
        {
          accountId: "acct-grok-there",
          accountLabel: "team",
          providerId: "xai",
          models: ["grok-4.7", "grok-4.6", "grok-build-0.1"].map((id) => ({ provider: "xai", id })),
        },
      ],
      quotaModels: () => undefined,
    });
    slots.reconcile();
    slots.setSlotMembership("xai/grok-4.6", "low", true);
    const notes: string[] = [];
    const pass = (computers: readonly { deviceId: string; said: ComputerSignIns }[]) =>
      reconcileModelNews({
        vault: { availableModelsByAccount: () => [] },
        served: { reads: () => true, read: () => undefined },
        computers,
        slots,
        providerName: () => "Grok",
        note: (text) => notes.push(text),
      });
    return { pass, notes };
  };

  it("says a model left an account there once its read list no longer names it", () => {
    const { pass, notes } = world();
    pass([{ deviceId: MAC_MINI, said: said(["grok-4.7", "grok-4.6", "grok-build-0.1"], true) }]);
    expect(notes).toEqual([]);
    pass([{ deviceId: MAC_MINI, said: said(["grok-4.7", "grok-build-0.1"], true) }]);
    expect(notes.filter((text) => text.startsWith(modelGoneLead("Grok")))).toEqual([
      "Grok no longer serves grok-4.6 - it was in low.",
    ]);
  });

  it("says nothing from a list that computer did not read, or from one too old to say", () => {
    for (const read of [false, undefined]) {
      const { pass, notes } = world();
      pass([{ deviceId: MAC_MINI, said: said(["grok-4.7", "grok-4.6", "grok-build-0.1"], read) }]);
      pass([{ deviceId: MAC_MINI, said: said(["grok-4.7", "grok-build-0.1"], read) }]);
      expect(notes.filter((text) => text.startsWith(modelGoneLead("Grok")))).toEqual([]);
    }
  });
});
