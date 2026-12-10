import { beforeEach, expect, test } from "vitest";
import type {
  ObserveSessionSummary,
  ObserveTurn,
  ObserveUsageTotals,
} from "../../src/shared/observe";
import {
  crew,
  detailOf,
  drawObserve,
  main,
  one,
  publish,
  scroller,
  size,
  words,
} from "./observeFrame";

/**
 * What the Observe frame draws for the selected session, as
 * docs/dev-observe.md describes it ("Detail pane (read)" and its timeline
 * table). The frame program is served as one text, so these hold every
 * header line, turn and usage figure in place while the way that text is put
 * together changes.
 */

const at = new Date(2026, 10, 29, 18, 41, 2).getTime();

const header = () => one("[data-observe-detail-header]") as HTMLElement;

const badges = (region: Element | null) =>
  [...(region?.querySelectorAll(".badge") ?? [])].map((badge) => [badge.className, words(badge)]);

const lines = (selector: string) => [...header().querySelectorAll(selector)].map(words);

beforeEach(() => drawObserve());

test("names a crewmate's kind, status, backend, model, identity, routing and card threads in its header", async () => {
  const build: ObserveSessionSummary = {
    ...crew("build"),
    title: "Fix the meter test",
    status: "interrupted",
    backend: null,
    model: "openai-codex/luna",
    authFailure: true,
    repo: "infinitary",
    startedAt: at,
    endedAt: at + 3_600_000,
    routing: {
      tier: "high",
      served: "medium",
      rule: "R5",
      kind: "fix",
      kindSource: "classifier:xai/grok-4.6",
      rigor: "reviewed",
      deliverable: "change",
      review: "pass · risk low",
      reviewOf: null,
    },
  };
  await publish("observe.sessions", [main, build]);
  one('[data-observe-session="build"]')?.click();
  await publish("observe.session", {
    ...detailOf(build, []),
    threads: [
      {
        cardId: "merge",
        title: "Merge the meter fix",
        messages: [
          { id: 1, cardId: "merge", who: "captain", text: "Merge it once checks pass.", at },
          { id: 2, cardId: "merge", who: "crewmate", text: "The checks pass.", at: at + 60_000 },
        ],
      },
    ],
  });
  expect(lines(".header-title .name")).toEqual(["Fix the meter test"]);
  expect(badges(header().querySelector(".header-title"))).toEqual([
    ["badge outline", "crewmate"],
    ["badge warn mono", "interrupted"],
    ["badge outline mono", "backend unknown"],
    ["badge outline mono", "Session model: openai-codex/luna"],
    ["badge danger mono", "auth"],
  ]);
  expect(header().querySelector("[data-observe-role]")).toBeNull();
  expect(
    lines(".header-identity:not([data-observe-routing]):not([data-observe-threads]) > span"),
  ).toEqual(["task build", "infinitary", "start 18:41:02", "end 19:41:02"]);
  expect(lines("[data-observe-routing] > span")).toEqual([
    "rule R5",
    "tier high",
    "served medium",
    "fix (classifier:xai/grok-4.6)",
    "delivers change",
    "rigor reviewed",
    "review pass · risk low",
  ]);
  expect(lines("[data-observe-threads] > span")).toEqual([
    "Merge the meter fix: 2 · last crewmate",
  ]);
  expect(header().querySelector(".header-usage")).toBeNull();
  expect(words(scroller().querySelector(".error-banner"))).toBe(
    "Auth failure. The session ended with an error.",
  );
});

test("leaves out routing the ladder served as asked, and any routing or error that is absent", async () => {
  const routed: ObserveSessionSummary = {
    ...crew("routed"),
    error: "The provider is overloaded.",
    routing: {
      tier: "high",
      served: "high",
      rule: null,
      kind: "fix",
      kindSource: null,
      rigor: null,
      deliverable: null,
      review: null,
      reviewOf: null,
    },
  };
  const unrouted: ObserveSessionSummary = {
    ...crew("unrouted"),
    routing: {
      tier: null,
      served: null,
      rule: null,
      kind: null,
      kindSource: null,
      rigor: null,
      deliverable: null,
      review: null,
      reviewOf: null,
    },
  };
  await publish("observe.sessions", [main, routed, unrouted]);
  expect(badges(header().querySelector(".header-title"))).toEqual([
    ["badge accent", "main"],
    ["badge accent mono", "streaming"],
  ]);
  expect(header().querySelector(".header-title .badge.accent.mono > .dot")).not.toBeNull();
  expect(header().querySelector("[data-observe-routing]")).toBeNull();
  expect(lines(".header-identity > span")).toEqual(["task firstmate"]);

  one('[data-observe-session="routed"]')?.click();
  await publish("observe.session", detailOf(routed, []));
  expect(lines("[data-observe-routing] > span")).toEqual(["tier high", "fix"]);
  expect(header().querySelector("[data-observe-threads]")).toBeNull();
  expect(words(scroller().querySelector(".error-banner"))).toBe("The provider is overloaded.");

  one('[data-observe-session="unrouted"]')?.click();
  await publish("observe.session", detailOf(unrouted, []));
  expect(header().querySelector("[data-observe-routing]")).toBeNull();
  expect(scroller().querySelector(".error-banner")).toBeNull();
});

test("draws each turn kind with its label and tone, a turn's usage, and the live tools and text after them", async () => {
  size(1000, 1400);
  const timeline: ObserveTurn[] = [
    { id: "context", at, kind: "context", text: "repos: infinitary" },
    { id: "user", at, kind: "user", text: "look at the quota burn" },
    { id: "op", at, kind: "op", text: "Crew report: the meter fix is ready" },
    { id: "assistant", at, kind: "assistant", text: "I will read the meter test." },
    { id: "bash", at, kind: "tool", toolName: "bash", text: "pnpm test meter" },
    { id: "read", at, kind: "tool", toolName: "read", isError: true, text: "ENOENT: meter.ts" },
    { id: "unnamed", at, kind: "tool", text: "done" },
    { id: "quiet", at, kind: "tool", toolName: "emit_card", text: "" },
    {
      id: "usage",
      at,
      kind: "usage",
      text: "",
      usage: { input: 1_200, output: 80, cacheRead: 2_500_000, cacheWrite: 1_000, cost: 0.0123 },
    },
    { id: "error", at, kind: "error", text: "401 Unauthorized" },
    { id: "compaction", at, kind: "compaction", text: "Compacted 40 turns" },
  ];
  await publish("observe.session", detailOf(main, timeline));
  await publish("observe.live", {
    id: main.id,
    text: "Reading the meter",
    tools: [
      { callId: "c1", toolName: "bash" },
      { callId: "c2", toolName: "read", isError: true },
    ],
  });
  const drawn = [...scroller().querySelectorAll("[data-observe-turn]")].map((row) => {
    const body = row.querySelector(".turn-main > :nth-child(2)");
    return [
      row.getAttribute("data-observe-turn"),
      words(row.querySelector(".turn-clock")),
      row.querySelector(".turn-label")?.className,
      words(row.querySelector(".turn-label")),
      body?.className ?? null,
      words(body),
    ];
  });
  expect(drawn).toEqual([
    [
      "context",
      "18:41:02",
      "turn-label tone-fg3",
      "context",
      "turn-text context tone-fg3",
      "repos: infinitary",
    ],
    [
      "user",
      "18:41:02",
      "turn-label tone-fg1",
      "you",
      "turn-text tone-fg1",
      "look at the quota burn",
    ],
    [
      "op",
      "18:41:02",
      "turn-label tone-fg3",
      "op",
      "turn-text tone-fg3",
      "Crew report: the meter fix is ready",
    ],
    [
      "assistant",
      "18:41:02",
      "turn-label tone-fg2",
      "assistant",
      "turn-text tone-fg2",
      "I will read the meter test.",
    ],
    [
      "tool",
      "18:41:02",
      "turn-label tone-fg2",
      "bash",
      "turn-text mono tone-fg2",
      "pnpm test meter",
    ],
    [
      "tool",
      "18:41:02",
      "turn-label tone-danger",
      "read",
      "turn-text mono tone-danger",
      "ENOENT: meter.ts",
    ],
    ["tool", "18:41:02", "turn-label tone-fg2", "tool", "turn-text mono tone-fg2", "done"],
    ["tool", "18:41:02", "turn-label tone-fg2", "emit_card", null, ""],
    [
      "usage",
      "18:41:02",
      "turn-label tone-fg2",
      "usage",
      "turn-usage",
      "1.2k in · 80 out · 2.5m cache · 1.0k cache write · $0.0123",
    ],
    [
      "error",
      "18:41:02",
      "turn-label tone-danger",
      "error",
      "turn-text tone-danger",
      "401 Unauthorized",
    ],
    [
      "compaction",
      "18:41:02",
      "turn-label tone-fg3",
      "compact",
      "turn-text tone-fg3",
      "Compacted 40 turns",
    ],
    ["tool", "live", "turn-label tone-fg2", "bash", "turn-text mono tone-fg2", "running"],
    ["tool", "live", "turn-label tone-danger", "read", "turn-text mono tone-danger", "failed"],
    [
      "assistant",
      "live",
      "turn-label tone-fg2",
      "assistant",
      "turn-text tone-fg2",
      "Reading the meter",
    ],
  ]);
});

test("labels recorded usage by model with how each was attributed, and says what the coverage counts", async () => {
  const counted = {
    reported: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    records: 1,
    priced: 1,
  };
  const usage: ObserveUsageTotals = {
    input: 2_500_000,
    output: 12_000,
    cacheRead: 800,
    cacheWrite: 0,
    cost: 1.2345,
    turns: 3,
    records: 3,
    priced: 3,
    reported: { input: 3, output: 3, cacheRead: 3, cacheWrite: 3 },
    models: [
      {
        provider: "anthropic-claude",
        model: "opus",
        attribution: "served",
        input: 2_000_000,
        output: 10_000,
        cacheRead: 800,
        cacheWrite: 0,
        cost: 1.2,
        ...counted,
      },
      {
        provider: "openai-codex",
        model: "luna",
        attribution: "requested",
        input: 500_000,
        output: 2_000,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0.0345,
        ...counted,
      },
      {
        provider: null,
        model: null,
        attribution: "historical",
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0,
        ...counted,
      },
    ],
  };
  const totals =
    "2.5m in · 12.0k out · 800 cache read · 0 cache write · Estimated $1.2345 (3/3 records priced) · 3 usage records";
  const { models: _models, ...unattributed } = usage;
  const single: ObserveUsageTotals = { ...usage, models: usage.models?.slice(0, 1) };
  await publish("observe.sessions", [
    { ...main, usage },
    { ...crew("unknown"), usage: unattributed },
    { ...crew("single"), usage: single },
  ]);
  const rowUsage = (id: string) => words(one(`[data-observe-session="${id}"] .row-usage`));
  expect(rowUsage("firstmate")).toBe(`Recorded usage (model attribution incomplete) · ${totals}`);
  expect(rowUsage("unknown")).toBe(`Recorded usage (model coverage unknown) · ${totals}`);
  expect(rowUsage("single")).toBe(`Recorded usage (1 recorded model) · ${totals}`);

  await publish("observe.session", detailOf({ ...main, usage }, []));
  expect(lines(".header-usage:not([data-observe-model-usage])")).toEqual([
    `Recorded usage · ${totals}`,
    "Coverage counts saved records, not dollars or turns. Unrecorded usage is not included.",
  ]);
  expect(lines("[data-observe-model-usage] > div")).toEqual([
    "anthropic-claude/opus (provider-reported) · 2.0m in · 10.0k out · 800 cache read · 0 cache write · Estimated $1.2000 (1/1 records priced) · 1 usage record",
    "openai-codex/luna (requested model) · 500.0k in · 2.0k out · 0 cache read · 0 cache write · Estimated $0.0345 (1/1 records priced) · 1 usage record",
    "Model not recorded (attribution unknown) · 0 in · 0 out · 0 cache read · 0 cache write · Estimated $0.0000 (1/1 records priced) · 1 usage record",
  ]);
  expect(words(header().querySelector("[data-observe-model-usage]")?.firstChild ?? null)).toBe(
    "Recorded usage by model (not conversation turns):",
  );

  // With the requests read, the coverage line says a request kind counts requests.
  await publish("observe.session", {
    ...detailOf({ ...main, usage }, []),
    requests: { kinds: [], rereadsBy: [], rereads: [] },
  });
  expect(lines("[data-observe-requests] > div")).toEqual(["No re-reads after a pause recorded."]);
  expect(
    lines(".header-usage:not([data-observe-model-usage]):not([data-observe-requests])").at(-1),
  ).toBe(
    "Coverage counts saved records, not dollars or turns; by request kind it counts requests, and one record can hold several. Unrecorded usage is not included.",
  );
});

test("asks for a session when the selected one leaves the list before its transcript arrives", async () => {
  await publish("observe.sessions", [main, crew("gone")]);
  one('[data-observe-session="gone"]')?.click();
  await publish("observe.sessions", [main]);
  expect(header()).toBeNull();
  expect(words(one("[data-observe-header-scroll] .detail-empty"))).toBe("Select a session.");
  expect(scroller().querySelectorAll("[data-window-id]")).toHaveLength(0);
});
