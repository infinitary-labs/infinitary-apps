import { type Said, wordSaid } from "@shared/i18n/said";
import { type ComputerSignIns, computerSignInsSchema } from "@shared/signIns";
import { describe, expect, it } from "vitest";
import {
  CLAUDE_CODE_2_1_352_LIST,
  CLAUDE_CODE_2_1_358_LIST,
} from "../../../tests/helpers/claudeCodeLists";
import { canonicalClaudeModelIds } from "../claude/claudeModelCatalog";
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
// list that computer marks read, and never from one it does not. A Claude
// account's read list is the case a real computer sends: a Codex or Grok
// list there never drops a slotted model, which this Mac keeps
// (`narrowServedThere`).
describe("model news over every computer's accounts", () => {
  const MAC_MINI = "dev-mac-mini";
  const CLAUDE = "anthropic-claude";
  const said = (ids: readonly string[], read: boolean | undefined): ComputerSignIns =>
    computerSignInsSchema.parse({
      providers: [],
      accounts: [
        {
          id: "acct-claude-there",
          providerId: CLAUDE,
          kind: "subscription_oauth",
          label: "work",
          enabled: true,
          connected: true,
          pinned: false,
          createdAt: Date.parse("2026-11-02T09:00:00.000Z"),
        },
      ],
      quota: null,
      served: [
        {
          accountId: "acct-claude-there",
          models: ids.map((id) => ({ provider: CLAUDE, id })),
          ...(read === undefined ? {} : { read }),
        },
      ],
    });
  const SERVED = ["claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5"];
  const world = () => {
    const settings = new SettingsStore(openInMemoryDatabase());
    const slots = new ModelSlots({
      settings,
      accounts: () => [
        {
          accountId: "acct-claude-there",
          accountLabel: "work",
          providerId: CLAUDE,
          models: SERVED.map((id) => ({ provider: CLAUDE, id })),
        },
      ],
      quotaModels: () => undefined,
    });
    slots.reconcile();
    slots.setSlotMembership(`${CLAUDE}/claude-sonnet-4-6`, "low", true);
    const notes: string[] = [];
    const pass = (computers: readonly { deviceId: string; said: ComputerSignIns }[]) =>
      reconcileModelNews({
        vault: { availableModelsByAccount: () => [] },
        served: { reads: () => true, read: () => undefined },
        computers,
        slots,
        providerName: () => "Claude",
        note: (text) => notes.push(text),
      });
    return { pass, notes };
  };
  const gone = (notes: readonly string[]) =>
    notes.filter((text) => text.startsWith(modelGoneLead("Claude")));

  it("says a model left an account there once its read list no longer names it", () => {
    const { pass, notes } = world();
    pass([{ deviceId: MAC_MINI, said: said(SERVED, true) }]);
    expect(gone(notes)).toEqual([]);
    pass([{ deviceId: MAC_MINI, said: said(["claude-opus-4-8", "claude-haiku-4-5"], true) }]);
    expect(gone(notes)).toEqual(["Claude no longer serves claude-sonnet-4-6 - it was in low."]);
  });

  it("says nothing from a list that computer did not read, or from one too old to say", () => {
    for (const read of [false, undefined]) {
      const { pass, notes } = world();
      pass([{ deviceId: MAC_MINI, said: said(SERVED, read) }]);
      pass([{ deviceId: MAC_MINI, said: said(["claude-opus-4-8", "claude-haiku-4-5"], read) }]);
      expect(gone(notes)).toEqual([]);
    }
  });
});

// INA-2's part say-why-update, item 5: "One feed line per model and computer,
// once", for a shipped model the home's Claude Code is too old to list.
describe("model news for an older Claude Code", () => {
  const CLAUDE = "anthropic-claude";
  const world = (reading: { version: string; ids: string[] }) => {
    const settings = new SettingsStore(openInMemoryDatabase());
    const slots = new ModelSlots({ settings, accounts: () => [], quotaModels: () => undefined });
    const said: Said[] = [];
    const pass = (now = reading) =>
      reconcileModelNews({
        vault: {
          availableModelsByAccount: () => [
            {
              accountId: "acct-claude-here",
              accountLabel: "here",
              providerId: CLAUDE,
              models: now.ids.map((id) => ({ provider: CLAUDE, id, name: id })),
            },
          ],
        },
        served: {
          reads: () => true,
          read: () => ({
            models: now.ids.map((id) => ({ provider: CLAUDE, id, name: id })),
            at: 0,
            clientVersion: now.version,
          }),
        },
        slots,
        providerName: () => "Claude",
        note: () => {},
        olderClient: { tellOnce: (keys) => slots.tellOnce(keys), say: (line) => said.push(line) },
      });
    return { pass, said };
  };
  const reading = (version: string, rows: typeof CLAUDE_CODE_2_1_352_LIST) => ({
    version,
    ids: canonicalClaudeModelIds(rows),
  });

  it("says each model once, in the check line's words, however many passes read it", () => {
    const { pass, said } = world(reading("2.1.352", CLAUDE_CODE_2_1_352_LIST));
    pass();
    pass();
    expect(said.map((line) => wordSaid(line))).toEqual([
      "Claude Opus 5.6 needs Claude Code 2.1.354 or newer. This computer has 2.1.352.",
      "Claude Sonnet 5.6 needs Claude Code 2.1.354 or newer. This computer has 2.1.352.",
    ]);
  });

  it("says nothing on a Claude Code that lists the models", () => {
    const { pass, said } = world(reading("2.1.358", CLAUDE_CODE_2_1_358_LIST));
    pass();
    expect(said).toEqual([]);
  });
});
