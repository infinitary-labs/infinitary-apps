import { beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import type { ObserveRouting, ObserveSessionSummary } from "../../src/shared/observe";
import { DEFAULT_SHELL_PREFERENCES } from "../../src/shared/preferences";
import {
  crew,
  detailOf,
  doc,
  drawObserve,
  fail,
  list,
  main,
  mount,
  one,
  publish,
  scroller,
  settle,
  size,
  turns,
  words,
} from "./observeFrame";

/**
 * What the Observe frame draws in its session list and error region, as
 * docs/dev-observe.md describes it ("Session row (scan)", the Review group,
 * "Panels are not sessions"). The frame program is served as one text, so
 * these hold every word, badge and group in place while the way that text
 * is put together changes.
 */

const at = new Date(2026, 10, 29, 18, 41, 2).getTime();

const row = (id: string) => one(`[data-observe-session="${id}"]`) as HTMLElement;

const badges = (region: Element) =>
  [...region.querySelectorAll(".badge")].map((badge) => [badge.className, words(badge)]);

const lines = (region: Element, selector: string) =>
  [...region.querySelectorAll(selector)].map(words);

const groupIds = (group: string) =>
  [...list().querySelectorAll(`[data-observe-group="${group}"] [data-observe-session]`)].map(
    (row) => row.getAttribute("data-observe-session"),
  );

const routing = (review: string | null, reviewOf: string): ObserveRouting => ({
  tier: null,
  served: null,
  rule: "R9",
  kind: null,
  kindSource: null,
  rigor: null,
  deliverable: null,
  review,
  reviewOf,
});

beforeEach(() => drawObserve());

test("says each status in words, draws failures hotter, and lists Main, Crew and Review apart with each verdict", async () => {
  size(1000, 1400);
  const first: ObserveSessionSummary = {
    ...main,
    status: "idle",
    model: "anthropic-claude/opus",
    startedAt: at,
  };
  const sessions: ObserveSessionSummary[] = [
    first,
    {
      ...crew("stream"),
      status: "streaming",
      backend: "claude",
      repo: "infinitary",
      startedAt: at,
    },
    { ...crew("failed"), status: "failed" },
    { ...crew("auth"), status: "none", backend: null, authFailure: true },
    { ...crew("done"), status: "done" },
    { ...crew("cancelled"), status: "cancelled" },
    { ...crew("interrupted"), status: "interrupted" },
    { ...crew("passed"), status: "done", routing: routing("pass · risk low", "Crew stream") },
    { ...crew("waiting"), routing: routing(null, "Crew failed") },
  ];
  await publish("observe.sessions", sessions);

  const groups = [...list().querySelectorAll<HTMLElement>("[data-observe-group]")];
  expect(groups.map((group) => [group.getAttribute("data-observe-group"), group.hidden])).toEqual([
    ["orchestrator", false],
    ["crewmate", false],
    ["review", false],
  ]);
  expect(groups.map((group) => words(group.querySelector(".group-label")))).toEqual([
    "Main",
    "Crew",
    "Review",
  ]);
  expect(groupIds("orchestrator")).toEqual(["firstmate"]);
  expect(groupIds("crewmate")).toEqual([
    "stream",
    "failed",
    "auth",
    "done",
    "cancelled",
    "interrupted",
  ]);
  expect(groupIds("review")).toEqual(["passed", "waiting"]);

  expect(row("firstmate").className).toBe("session-row selected");
  expect(badges(row("firstmate"))).toEqual([
    ["badge accent", "main"],
    ["badge ok", "idle"],
    ["badge outline mono", "Session model: anthropic-claude/opus"],
  ]);
  expect(row("firstmate").querySelector("[data-model-chip]")).not.toBeNull();
  expect(lines(row("firstmate"), ".row-title")).toEqual(["First mate"]);
  expect(lines(row("firstmate"), ".row-role")).toEqual(["The session you talk to."]);
  expect(lines(row("firstmate"), ".row-identity")).toEqual(["firstmate · 18:41:02"]);

  expect(row("stream").className).toBe("session-row");
  expect(badges(row("stream"))).toEqual([
    ["badge accent", "streaming"],
    ["badge outline mono", "claude"],
  ]);
  expect(row("stream").querySelector(".badge.accent > .dot")).not.toBeNull();
  expect(lines(row("stream"), ".row-role")).toEqual([]);
  expect(lines(row("stream"), ".row-identity")).toEqual(["stream · infinitary · 18:41:02"]);

  expect(row("failed").className).toBe("session-row hot");
  expect(badges(row("failed"))).toEqual([
    ["badge danger", "failed"],
    ["badge outline mono", "pi"],
  ]);
  expect(row("auth").className).toBe("session-row hot");
  expect(badges(row("auth"))).toEqual([
    ["badge outline", "no session"],
    ["badge danger mono", "auth"],
  ]);
  expect(badges(row("done"))[0]).toEqual(["badge ok", "done"]);
  expect(badges(row("cancelled"))[0]).toEqual(["badge neutral", "cancelled"]);
  expect(badges(row("interrupted"))[0]).toEqual(["badge warn", "interrupted"]);

  expect(lines(row("passed"), ".row-identity")).toEqual([
    "passed",
    "pass · risk low · reviews Crew stream",
  ]);
  expect(lines(row("waiting"), ".row-identity")).toEqual([
    "waiting",
    "awaiting verdict · reviews Crew failed",
  ]);

  // A group with no sessions is left out.
  await publish("observe.sessions", sessions.slice(0, 3));
  expect(one('[data-observe-group="review"]')?.hidden).toBe(true);
});

test("steps through Main, Crew and Review in the list's order with the arrow keys, and Enter selects", async () => {
  await publish("observe.sessions", [
    main,
    crew("a"),
    crew("b"),
    { ...crew("r"), routing: routing(null, "Crew a") },
  ]);
  row("firstmate").focus();
  const focused = () => doc().activeElement?.getAttribute("data-observe-session");
  await expect.poll(focused).toBe("firstmate");
  for (const [key, id] of [
    ["{ArrowDown}", "a"],
    ["{ArrowDown}", "b"],
    ["{ArrowDown}", "r"],
    ["{ArrowDown}", "r"],
    ["{ArrowUp}", "b"],
  ]) {
    await userEvent.keyboard(key as string);
    await settle();
    await expect.poll(focused).toBe(id);
  }
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => words(one("[data-observe-detail-header] .name"))).toBe("Crew b");
  await settle();
  expect(row("b").className).toBe("session-row selected");
  expect(row("firstmate").className).toBe("session-row");
});

test("lists panels as mounts with their state and facts, never as sessions, and says why they are off", async () => {
  await publish("personal.mounts", {
    extensions: [
      mount({
        id: "notes",
        present: false,
        frame: null,
        error: { stage: "panel", message: "panel.tsx imports node:fs, which a panel may not" },
      }),
      mount({
        id: "weather",
        source: "installed",
        by: "Weather",
        running: true,
        reads: ["tasks.board", "quota.snapshot"],
        frame: { version: "fedcba9876543210" },
        server: { actions: ["refresh"], background: [{ id: "poll", everyMs: 60_000 }] },
      }),
      mount({ id: "tracker", present: false, placement: { x: "right", y: "bottom" } }),
      mount({ id: "empty", present: false, frame: null }),
    ],
  });
  const panels = () => one('[data-observe-group="personal"]');
  const panel = (id: string) => one(`[data-observe-mount="${id}"]`) as HTMLElement;
  await expect.poll(() => words(panels()?.querySelector(".group-label") ?? null)).toBe("Panels");
  expect(panels()?.querySelector("button")).toBeNull();

  expect(badges(panel("notes"))).toEqual([["badge danger", "panel refused"]]);
  expect(lines(panel("notes"), ".row-identity")).toEqual(["notes · left rail, top"]);
  expect(lines(panel("notes"), ".row-role.tone-danger")).toEqual([
    "panel.tsx imports node:fs, which a panel may not",
  ]);

  expect(badges(panel("weather"))).toEqual([
    ["badge ok", "on a rail"],
    ["badge accent", "building"],
    ["badge neutral", "added · Weather"],
    ["badge neutral mono", "server"],
  ]);
  expect(panel("weather").querySelector(".badge.accent > .dot")).not.toBeNull();
  expect(lines(panel("weather"), ".row-title")).toEqual(["weather"]);
  expect(lines(panel("weather"), ".row-identity")).toEqual([
    "weather · left rail, top · frame fedcba98 · 1 action(s) · poll 60s · tasks.board quota.snapshot",
  ]);

  expect(badges(panel("tracker"))).toEqual([["badge outline", "waiting on its data"]]);
  expect(lines(panel("tracker"), ".row-identity")).toEqual([
    "tracker · right rail, bottom · frame 01234567",
  ]);
  expect(badges(panel("empty"))).toEqual([["badge outline", "no panel"]]);

  await publish("shell.preferences", {
    ...DEFAULT_SHELL_PREFERENCES,
    panels: { enabled: false, offReason: "captain" },
  });
  expect(words(panels()?.querySelector(".mount-note") ?? null)).toBe(
    "Off by the switch in Settings > General > Your panels, the captain's own and the added ones. Nothing is compiled, mounted, or loaded.",
  );
  expect(panels()?.querySelectorAll("[data-observe-mount]")).toHaveLength(0);
  await publish("shell.preferences", {
    ...DEFAULT_SHELL_PREFERENCES,
    panels: { enabled: false, offReason: "safe-mode" },
  });
  expect(words(panels()?.querySelector(".mount-note") ?? null)).toBe(
    "Off: the app closed twice just after starting, so this launch came up without them - the captain's own and the added ones. The switch is Settings > General > Your panels.",
  );

  // On, with no panel at all, there is no group.
  await publish("shell.preferences", DEFAULT_SHELL_PREFERENCES);
  await publish("personal.mounts", { extensions: [] });
  expect(panels()).toBeNull();
});

test("says why the list could not load until the next list arrives, and a failed transcript read goes back to loading", async () => {
  const error = () => one("[data-observe-error]") as HTMLElement;
  expect(error().hidden).toBe(true);
  await fail("observe.sessions", "The Observe reads are off in this build.");
  expect(error().hidden).toBe(false);
  expect(words(error())).toBe("The Observe reads are off in this build.");
  await publish("observe.sessions", [main]);
  expect(error().hidden).toBe(true);
  expect(words(error())).toBe("");

  await publish("observe.session", detailOf(main, turns(3)));
  await expect.poll(() => scroller().querySelectorAll("[data-observe-turn]").length).toBe(3);
  await fail("observe.session", "The transcript could not be read.");
  expect(scroller().querySelectorAll("[data-observe-turn]")).toHaveLength(0);
  expect(words(scroller().querySelector("[data-observe-loading]"))).toBe("Loading the transcript.");
});

test("says why when the host refuses the list read", async () => {
  await drawObserve({ read: "observe.sessions", message: "Observe is not on in this build." });
  const error = one("[data-observe-error]") as HTMLElement;
  expect(error.hidden).toBe(false);
  expect(words(error)).toBe("Observe is not on in this build.");
});
