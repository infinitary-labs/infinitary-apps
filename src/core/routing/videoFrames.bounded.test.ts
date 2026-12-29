import { REVIEW_ADVICE_SOURCE } from "@shared/reviewAdvice";
import type { WorkShape } from "@shared/routingPolicy";
import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import type { QuotaService } from "../quota/quotaService";
import { DecisionStore } from "../storage/decisionStore";
import { SettingsStore } from "../storage/settingsStore";
import { ModelSlots } from "./modelSlots";
import { Router } from "./router";

/**
 * The maintainers' ask on public issue #2256: a video must never stop, hold
 * or fail a start that works today, and its frames only prefer a model that
 * reads pictures (docs/routing.md, "Pictures"). As two rules:
 *
 * 1. With a video's frames, work goes where it goes without them, except to a
 *    model that reads pictures at the same level: never held, never at another
 *    level, never off a model a person named, pinned or prefers, never onto a
 *    provider a review avoids more, and never onto a nearly spent account or
 *    credits it did not need.
 * 2. Where such a model can take the work, it does.
 *
 * A bounded check on the real router and levels: every combination of what
 * three models read, what is left of each one's allowance and whether it is
 * placed at the level asked for, at the next one tried or at none, for eight
 * kinds of ask.
 */

const CODEX = { provider: "openai-codex", id: "gpt-6.1-terra" };
const GROK = { provider: "xai", id: "grok-4.7" };
// Served by its own client, so no def describes it: it reads pictures.
const CLAUDE = { provider: "anthropic-claude", id: "claude-sonnet-5-5" };
const MODELS = [
  { ref: CODEX, row: "codex" },
  { ref: GROK, row: "grok" },
  { ref: CLAUDE, row: "claude" },
];
const keyOf = (ref: { provider: string; id: string }) => `${ref.provider}/${ref.id}`;

type Allowance = "room" | "nearly spent" | "on credits" | "spent";
type Reads = "pictures" | "text" | "unknown";
type Placed = "asked" | "next" | "none";
type State = { reads: Reads; allowance: Allowance; placed: Placed };

const ALLOWANCES: readonly Allowance[] = ["room", "nearly spent", "on credits", "spent"];
const states = (reads: readonly Reads[], allowances: readonly Allowance[]): State[] =>
  (["asked", "next"] as const).flatMap((placed) =>
    reads.flatMap((read) => allowances.map((allowance) => ({ reads: read, allowance, placed }))),
  );
/** Placed at no level, only a name or a pin reaches it, so its allowance is ample. */
const unplaced = (reads: readonly Reads[]): State[] =>
  reads.map((read) => ({ reads: read, allowance: "room", placed: "none" }));
const CODEX_READS = ["pictures", "text", "unknown"] as const;
const CODEX_STATES = [...states(CODEX_READS, ALLOWANCES), ...unplaced(CODEX_READS)];
const GROK_READS = ["pictures", "text"] as const;
const GROK_STATES = [...states(GROK_READS, ALLOWANCES), ...unplaced(GROK_READS)];
const CLAUDE_STATES = states(["pictures"], ["room", "nearly spent"]);

/** How dear work on each allowance is, typed from rule 1. */
const DEARNESS: Record<Allowance, number> = {
  room: 0,
  "nearly spent": 1,
  "on credits": 2,
  spent: 3,
};

const work: WorkShape = { kind: "unclear", kind_source: "none" };
type Level = "premium" | "high" | "medium";
const ASKS: readonly {
  name: string;
  shape: WorkShape;
  /** The level it asks for and the next one tried (docs/routing.md); high and medium unless said. */
  levels?: { asked: Level; next: Level };
  pin?: typeof CODEX;
  avoidProvider?: string;
  avoidAlso?: string;
  /** The model a person named, pinned or gave the review: while it serves, nothing swaps it. */
  chosen?: typeof CODEX;
}[] = [
  { name: "a hard task", shape: work },
  {
    name: "a normal task",
    shape: { ...work, intelligence: "medium" },
    levels: { asked: "medium", next: "high" },
  },
  {
    name: "an on demand ask",
    shape: { ...work, premium_ask: true },
    levels: { asked: "premium", next: "high" },
  },
  { name: "Codex named", shape: { ...work, override_model_id: keyOf(CODEX) }, chosen: CODEX },
  { name: "Codex pinned", shape: work, pin: CODEX, chosen: CODEX },
  {
    name: "a review of Codex's work",
    shape: { ...work, kind: "review", kind_source: "host:review" },
    avoidProvider: CODEX.provider,
  },
  {
    name: "advice on Codex's review of Grok's work",
    shape: { ...work, kind: "review", kind_source: REVIEW_ADVICE_SOURCE },
    avoidProvider: CODEX.provider,
    avoidAlso: GROK.provider,
  },
  {
    name: "a review a direction gives to Codex",
    shape: { ...work, kind: "review", kind_source: "host:review", review_model: keyOf(CODEX) },
    chosen: CODEX,
  },
];

/** How much a review avoids a provider: `avoidProvider` first, `avoidAlso` after it. */
const avoidance = (ask: (typeof ASKS)[number], provider: string) =>
  provider === ask.avoidProvider ? 2 : provider === ask.avoidAlso ? 1 : 0;

/** The router over one placement of the models, answering for the states it is given. */
function routing(placed: readonly Placed[], { levels, pin }: (typeof ASKS)[number]) {
  const db = freshDatabase();
  const settings = new SettingsStore(db);
  if (pin) settings.setRoutingSettings({ ...settings.getRoutingSettings(), pins: [pin] });
  const slots = new ModelSlots({
    settings,
    accounts: () =>
      MODELS.map(({ ref, row }) => ({
        accountId: row,
        accountLabel: row,
        providerId: ref.provider,
        models: [ref],
      })),
    quotaModels: () => undefined,
  });
  const at = levels ?? { asked: "high", next: "medium" };
  for (const [index, { ref }] of MODELS.entries()) {
    const place = placed[index];
    if (place && place !== "none") slots.setSlotMembership(keyOf(ref), at[place], true);
  }
  let now: readonly State[] = [];
  const router = new Router({
    settings,
    slots,
    decisions: new DecisionStore(db),
    quota: {
      latest: () => undefined,
      latestModels: () => ({
        generatedAt: "now",
        models: MODELS.map(({ ref, row }, index) => {
          const allowance = now[index]?.allowance;
          const percent = { room: 80, "nearly spent": 5, "on credits": 0, spent: 0 };
          return {
            provider: row,
            id: ref.id,
            label: ref.id,
            effectivePercentRemaining: percent[allowance ?? "room"],
            spendPriority: 1,
            lastsThroughReset: true,
            ...(allowance === "on credits" ? { onCredits: true } : {}),
          };
        }),
      }),
    } as unknown as QuotaService,
    availableModels: () => MODELS.map(({ ref }) => ref),
    capabilityFor: (ref) => {
      const reads = now[MODELS.findIndex((model) => model.ref.provider === ref.provider)]?.reads;
      if (ref.provider === CLAUDE.provider || reads === "unknown") return undefined;
      const input = reads === "pictures" ? ["text", "image"] : ["text"];
      return { reasoning: true, input, contextWindow: 400_000 };
    },
  });
  return (cases: readonly State[], ask: (typeof ASKS)[number], frames: boolean) => {
    now = cases;
    return router.preview("say what happens in this recording", ask.shape, {
      placed: { work: [], samples: [], charges: {} },
      ...(ask.avoidProvider ? { avoidProvider: ask.avoidProvider } : {}),
      ...(ask.avoidAlso ? { avoidAlso: ask.avoidAlso } : {}),
      ...(frames ? { frames } : {}),
    });
  };
}

it("a start with a video's frames goes where it goes without them, or to a model that reads pictures and serves as well", () => {
  const routers = new Map<string, ReturnType<typeof routing>>();
  let checked = 0;
  /** The asks a case of each outcome came up under, so no rule passes for want of a case. */
  const seen = { moved: new Set<string>(), stayed: new Set<string>(), held: new Set<string>() };
  for (const codex of CODEX_STATES)
    for (const grok of GROK_STATES)
      for (const claude of CLAUDE_STATES) {
        const cases = [codex, grok, claude];
        const said = MODELS.map(({ row }, index) => `${row}: ${JSON.stringify(cases[index])}`);
        const placed = cases.map((state) => state.placed);
        for (const ask of ASKS) {
          const at = `${ask.name}: ${placed.join()}`;
          const route = routers.get(at) ?? routing(placed, ask);
          routers.set(at, route);
          const context = `${ask.name}; ${said.join("; ")}`;
          const plain = route(cases, ask, false);
          const framed = route(cases, ask, true);
          checked += 1;
          const usual = plain.result.choice;
          const taken = framed.result.choice;
          expect(framed.requiresReasoningWait, `held: ${context}`).toBe(
            plain.requiresReasoningWait,
          );
          if (plain.requiresReasoningWait) seen.held.add(ask.name);
          if (!usual || !taken) {
            expect(taken, `chosen: ${context}`).toEqual(usual);
            continue;
          }
          const stateOf = (ref: { provider: string }) =>
            cases[MODELS.findIndex((model) => model.ref.provider === ref.provider)] as State;
          const was = stateOf(usual);
          const is = stateOf(taken);
          const byChoice = ask.chosen !== undefined && keyOf(usual) === keyOf(ask.chosen);
          const servesAsWell = (state: State, ref: { provider: string }) =>
            state.reads === "pictures" &&
            state.placed === was.placed &&
            state.allowance !== "spent" &&
            DEARNESS[state.allowance] <= DEARNESS[was.allowance] &&
            avoidance(ask, ref.provider) <= avoidance(ask, usual.provider);
          if (keyOf(taken) !== keyOf(usual)) {
            seen.moved.add(ask.name);
            expect(byChoice || was.reads === "pictures", `left: ${context}`).toBe(false);
            expect(servesAsWell(is, taken), `took ${keyOf(taken)}: ${context}`).toBe(true);
          } else if (was.reads !== "pictures" && !byChoice) {
            seen.stayed.add(ask.name);
            const better = MODELS.filter(({ ref }) => servesAsWell(stateOf(ref), ref));
            expect(better, `passed over: ${context}`).toEqual([]);
          }
        }
      }
  expect(checked).toBe(
    CODEX_STATES.length * GROK_STATES.length * CLAUDE_STATES.length * ASKS.length,
  );
  // A named or pinned model is never swapped; the rest reach every outcome. An
  // on demand ask is held where its level serves nothing, with a video or without.
  const swappable = ASKS.map(({ name }) => name).filter(
    (name) => name !== "Codex named" && name !== "Codex pinned",
  );
  expect([...seen.moved].sort()).toEqual([...swappable].sort());
  expect([...seen.stayed].sort()).toEqual([...swappable].sort());
  expect([...seen.held]).toEqual(["an on demand ask"]);
}, 30_000);
