import { modelSlotsViewSchema } from "@shared/modelSlots";
import { describe, expect, it } from "vitest";
import { settingsPage } from "./phonePages";
import type {
  PhonePageEvent,
  PhonePageFacts,
  PhonePageOutput,
  PhoneRow,
} from "./phoneSettingsPage";

/**
 * Models on a phone (INF-24990's approved plan, "Every setting"): what the
 * page says where a phone or a computer differs from the usual one. What each
 * press changes on a real home is `tests/phone-models.test.ts`'s, and the
 * rules every page keeps `tests/phone-settings-rules.bounded.test.ts`'s.
 */
const KEY = "openai-codex/gpt-6";

const slots = modelSlotsViewSchema.parse({
  models: [
    {
      provider: "openai-codex",
      providerLabel: "Codex",
      id: "gpt-6",
      label: "GPT 6",
      slots: ["high"],
      reasoningCapabilities: { levels: ["low", "high"] },
      speeds: ["standard", "fast"],
    },
  ],
  byName: [],
  usingDefaults: false,
});

const ANSWERS = {
  slots,
  routing: { dynamicRouting: true, pins: [] },
  available: [{ provider: "openai-codex", id: "gpt-6" }],
  firstmate: null,
  firstmateAccount: null,
  accounts: [],
  providers: [],
  quota: null,
  cost: { limit: { usd: 25 } },
  policy: null,
  shown: { shown: false },
  crew: { pick: "full", mode: "full", allowed: ["full", "auto", "ask"] },
};

const FACTS: PhonePageFacts = {
  home: "harbor",
  canChange: true,
  reached: true,
  asksOwner: true,
  changes: ["crew-approval"],
  answers: ANSWERS,
  refused: {},
  now: 1,
};

/** Runs each press from a page just opened, and answers what stands after the last. */
function shows(facts: Partial<PhonePageFacts>, ...presses: [row: string, value?: string][]) {
  const events = [
    { type: "open", page: "models" },
    ...presses.map(([row, value]) => ({ type: "press", row, value })),
  ];
  let out: PhonePageOutput | null = null;
  for (const [index, event] of events.entries())
    out = settingsPage({
      state: out?.state ?? null,
      event: { ...event, fresh: `n${index}` } as PhonePageEvent,
      facts: { ...FACTS, ...facts },
    });
  const view = out?.view;
  if (!out || !view) throw new Error("No page is open");
  const row = (id: string): PhoneRow | undefined => view.rows.find((one) => one.id === id);
  return { view, row, sends: out.effects.filter((effect) => effect.do === "send") };
}

const KINDS_OF_CONTROL = ["switch", "pick", "amount", "hours", "sealed", "long-text"];

describe("Models on a phone", () => {
  it("shows a phone that may only read every value and no control", () => {
    const why = "This phone can only look.";
    const pages = [[], [["level:high"], [`model:${KEY}`]], [["firstmate"]]] as const;
    for (const presses of pages) {
      const { view } = shows(
        { canChange: false, why },
        ...presses.map(([row]) => [row] as [string]),
      );
      expect(view.rows[0]).toMatchObject({ kind: "note", text: why });
      const controls = view.rows.filter(
        (row) => KINDS_OF_CONTROL.includes(row.kind) || (row.kind === "action" && !row.opens),
      );
      expect(controls).toEqual([]);
    }
    const { row } = shows({ canChange: false, why });
    expect(row("crew-actions")).toMatchObject({ kind: "line", value: "Full access" });
    expect(row("cost-amount")).toMatchObject({ kind: "line", value: "$25" });
  });

  it("names who set the one way the crew may run, in place of its control", () => {
    const from = "/etc/infinitary/policy.json";
    const policy = {
      effective: { allowedApprovalModes: ["ask"] },
      sources: [
        {
          kind: "file",
          location: from,
          state: "applied",
          values: { allowedApprovalModes: ["ask"] },
        },
      ],
    };
    const crew = { pick: "ask", mode: "ask", allowed: ["ask"] };
    const { row } = shows({ answers: { ...ANSWERS, crew, policy } });
    expect(row("crew-actions")).toMatchObject({
      kind: "line",
      value: "Ask first",
      note: expect.stringContaining(from),
    });
    // A pick the policy no longer allows can still be changed to the one it does.
    const other = shows({
      answers: { ...ANSWERS, crew: { ...crew, pick: "full" }, policy },
    });
    expect(other.row("crew-actions")).toMatchObject({ kind: "pick", value: "full" });
    expect(other.row("crew-runs")).toMatchObject({ text: expect.stringContaining("Ask first") });
  });

  it("names an older computer as the one to update, and never asks it for what it lacks", () => {
    const { crew: _, ...answers } = ANSWERS;
    const out = settingsPage({
      state: null,
      event: { type: "open", page: "models", fresh: "n" },
      facts: { ...FACTS, changes: [], answers },
    });
    const asked = out.effects.flatMap((effect) => (effect.do === "read" ? effect.reads : []));
    expect(asked.map((read) => read.channel)).not.toContain("inf:settings:crew-actions:get");
    expect(out.view?.rows.find((row) => row.id === "crew-older")).toMatchObject({
      text: "Update Infinitary on harbor to make changes.",
    });
    expect(out.view?.rows.some((row) => row.id === "level:high")).toBe(true);
  });

  it("says why it is empty while nothing was read yet", () => {
    const empty = { answers: {} };
    expect(shows(empty).view.rows).toMatchObject([{ kind: "progress" }]);
    expect(shows({ ...empty, reached: false }).view.rows).toMatchObject([
      { kind: "note", tone: "warn" },
    ]);
    expect(
      shows({ ...empty, refused: { slots: "The computer said no." } }).view.rows,
    ).toMatchObject([{ text: "The computer said no." }]);
  });

  it("sets a model's speed, and never one its account cannot use", () => {
    const at: [string][] = [["level:high"], [`model:${KEY}`]];
    expect(shows({}, ...at, ["speed", "fast"]).sends).toMatchObject([
      { channel: "inf:models:speed:set", args: [KEY, "fast"] },
    ]);
    const [model] = slots.models;
    const only = { ...slots, models: [{ ...model, speeds: [] }] };
    const without = { answers: { ...ANSWERS, slots: only } };
    expect(shows(without, ...at, ["speed", "fast"]).sends).toEqual([]);
  });

  it("asks before the levels start over, and sends nothing on No", () => {
    const asking = shows({}, ["reset"]);
    expect(asking.row("ask:reset")).toMatchObject({ kind: "question", tone: "danger" });
    expect(asking.sends).toEqual([]);
    const no = shows({}, ["reset"], ["ask:reset", "no"]);
    expect([no.row("ask:reset"), no.sends]).toEqual([undefined, []]);
    expect(shows({}, ["reset"], ["ask:reset", "yes"]).sends).toMatchObject([
      { channel: "inf:models:slots:reset", args: [] },
    ]);
  });

  it("checks one account for new models at a time", () => {
    const account = (id: string, label: string) => ({
      id,
      providerId: "openai-codex",
      kind: "subscription_oauth",
      label,
      enabled: true,
      connected: true,
      pinned: false,
      createdAt: 1,
    });
    const { row } = shows({ answers: { ...ANSWERS, accounts: [account("a1", "Personal")] } }, [
      "checks",
    ]);
    expect(row("check:a1")).toMatchObject({ kind: "action", label: "Personal", note: "Codex" });
    expect(
      shows(
        { answers: { ...ANSWERS, accounts: [account("a1", "Personal")] } },
        ["checks"],
        ["check:a1"],
      ).sends,
    ).toMatchObject([{ channel: "inf:models:check", args: ["a1"], long: true }]);
  });
});
