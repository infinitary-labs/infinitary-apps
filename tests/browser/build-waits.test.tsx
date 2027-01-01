import type { BuildMenu } from "@shared/buildMenu";
import type { BuildWaits } from "@shared/buildWaits";
import type { Card } from "@shared/cards";
import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { draftStandIn, seededHome, subscribed, untouchedDraft } from "./freshHome";
import { drawnAgain, slowReads } from "./slowReads";
import { bodyDrawn, inShown, stageAtRest } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The heavy runs waiting on each computer, in the menu beside a plan's
 * approval. The captain's words: "make sure it's performant and doesn't
 * further delay the load of the dropdown". The task's goal adds: the Computer
 * row lists each computer with its wait, the line above the buttons says when
 * the builds would run on another computer than the plan did, the menu never
 * waits for a count, also from a silent computer, and an unknown wait is
 * shown as unknown, never as none.
 */

const TITLE = "Plan: read the meter on its first paint";
const MENU: BuildMenu = {
  ok: true,
  computers: [
    { id: "this-mac", name: "Kestrel" },
    { id: "dev-mini", name: "Harbor mini" },
    { id: "cloud", name: "Cloud sandbox" },
  ],
  models: [{ key: "anthropic/claude-opus-5-6", name: "Opus 5.6", level: "high" }],
  merging: true,
};
const waitsOf = (home: number, builds: string[], mini?: number): BuildWaits => ({
  ok: true,
  computers: [
    { id: "this-mac", name: "Kestrel", waiting: home },
    { id: "dev-mini", name: "Harbor mini", ...(mini === undefined ? {} : { waiting: mini }) },
    { id: "cloud", name: "Cloud sandbox", waiting: 0 },
  ],
  plan: "dev-mini",
  builds,
});

const found = (id: string) => document.querySelector<HTMLElement>(`[data-menu-item="${id}"]`);
const shown = async (id: string) => {
  await expect.poll(() => found(id)).not.toBeNull();
  return found(id) as HTMLElement;
};
const wait = (id: string) =>
  found(`computer:${id}`)?.querySelector("[data-menu-detail]")?.textContent;
const elsewhere = () => document.querySelector("[data-builds-elsewhere]")?.textContent ?? null;
const runs = (count: number) => m.buildMenuHeavyRunsWaiting({ count });
const unknownInLine = m.buildMenuWaitUnknownInLine();
/** The line where the builds run on Kestrel and the plan ran on Harbor mini. */
const onKestrel = (buildsWait: string, planWait: string) =>
  m.buildMenuBuildsElsewhere({ builds: "Kestrel", buildsWait, plan: "Harbor mini", planWait });

/** The window goes out of sight and comes back, as from another Space. */
function seenAgain() {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  hidden.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
}
afterEach(() => vi.restoreAllMocks());

/** The plan's card on the stage, its waits held until the test answers them. */
async function planShown(thisMac?: ThisMac) {
  const home = subscribed(await seededHome({ title: TITLE }));
  const [card] = home["inf:cards:list"] as Card[];
  if (!card) throw new Error("The seeded home lists no plan card");
  const bridge = fakeBridge(home);
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:cards:draft", draftStandIn([untouchedDraft(card)]).change);
  bridge.answer("inf:cards:build-menu", MENU);
  if (thisMac) bridge.answer("inf:devices:this-mac", thisMac);
  const waits = slowReads(bridge, "inf:cards:build-waits");
  await openSize();
  await openWindow(bridge);
  await bodyDrawn(TITLE);
  await stageAtRest();
  return { bridge, card, waits };
}

test("the menu opens with every row before any wait is answered, and each wait fills in where it stands", {
  timeout: 90_000,
}, async () => {
  const { bridge, card, waits } = await planShown();

  // Section: with no wait answered, every row is there and each computer's wait reads as unknown.
  expect(waits.request()).toEqual([card.id, "approve"]);
  expect(elsewhere()).toBeNull();
  await userEvent.click(inShown("[data-build-menu]"));
  await shown("merging");
  await userEvent.hover(await shown("computer"));
  await shown("computer:cloud");
  const unknown = m.buildMenuWaitUnknown();
  expect(["this-mac", "dev-mini", "cloud"].map(wait)).toEqual([unknown, unknown, unknown]);
  const tops = () =>
    ["this-mac", "dev-mini", "cloud"].map(
      (id) => found(`computer:${id}`)?.getBoundingClientRect().top,
    );
  const before = tops();

  /** Until the window has asked `more` times again, so the newest request is one no test answered. */
  const askedAgain = async (more = 1) => {
    const from = waits.count();
    await expect.poll(() => waits.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(from + more);
  };

  // Section: the counts fill in on the open menu, one with no reading stays unknown, and no row moves.
  waits.answer(waitsOf(67, ["this-mac"]));
  await expect.poll(() => wait("this-mac")).toBe(runs(67));
  expect([wait("dev-mini"), wait("cloud")]).toEqual([unknown, runs(0)]);
  expect(tops()).toEqual(before);
  await expect.poll(elsewhere).toBe(onKestrel(runs(67), unknownInLine));

  // Section: an unknown wait is read again by itself.
  await askedAgain();
  waits.answer(waitsOf(67, ["this-mac"], 0));
  await expect.poll(() => wait("dev-mini")).toBe(runs(0));

  // Section: on a connection slower than the window asks, an answer still counts once a later request is out.
  await askedAgain(2);
  waits.answer(waitsOf(67, ["this-mac"], 3), -2);
  await expect.poll(() => wait("dev-mini")).toBe(runs(3));

  // Section: picking the plan's own computer takes the line away, and nothing was pressed.
  await userEvent.click(await shown("computer:dev-mini"));
  await expect.poll(elsewhere).toBeNull();
  expect(bridge.requests("inf:cards:act")).toEqual([]);

  // Section: a read that fails leaves no old count standing for the wait now.
  await askedAgain();
  waits.fail("The connection went.");
  await drawnAgain();
  await userEvent.click(inShown("[data-build-menu]"));
  await userEvent.hover(await shown("computer"));
  await shown("computer:cloud");
  expect(wait("this-mac")).toBe(unknown);
});

// The review of the line above the buttons: a lost count leaves it standing and says the wait is unknown.
test("the line above the buttons stays with its waits unknown when a read fails or the window was long out of sight", {
  timeout: 60_000,
}, async () => {
  const { waits } = await planShown();
  const known = onKestrel(runs(67), runs(3));
  const lost = onKestrel(unknownInLine, unknownInLine);
  waits.answer(waitsOf(67, ["this-mac"], 3));
  await expect.poll(elsewhere).toBe(known);

  // Section: a failed read, after which an unknown wait is read once more soon, not at the next round.
  const asked = waits.count();
  await expect.poll(() => waits.count(), { timeout: 10_000 }).toBeGreaterThan(asked);
  waits.fail("The connection went.");
  await expect.poll(elsewhere).toBe(lost);
  const failed = waits.count();
  await expect.poll(() => waits.count(), { timeout: 10_000 }).toBeGreaterThan(failed);
  const answered = waits.count();
  waits.answer(waitsOf(67, ["this-mac"]));
  await expect.poll(elsewhere).toBe(onKestrel(runs(67), unknownInLine));
  await expect.poll(() => waits.count(), { timeout: 2_500 }).toBeGreaterThan(answered);
  waits.answer(waitsOf(67, ["this-mac"], 3));
  await expect.poll(elsewhere).toBe(known);

  // Section: back after longer than a count holds, the line stands before any answer.
  const clock = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => clock() + RESOURCE_MAX_AGE_MS + 1);
  seenAgain();
  await expect.poll(elsewhere).toBe(lost);
});

test("the sandbox is named in this window's words, whatever the home called it", async () => {
  const { waits } = await planShown();
  waits.answer({
    ok: true,
    computers: [
      { id: "this-mac", name: "Kestrel", waiting: 2 },
      { id: "cloud", name: "Cloud-Sandbox", waiting: 0 },
    ],
    plan: "this-mac",
    builds: ["cloud"],
  });
  await expect.poll(elsewhere).toBe(
    m.buildMenuBuildsElsewhere({
      builds: "Cloud sandbox",
      buildsWait: runs(0),
      plan: "Kestrel",
      planWait: runs(2),
    }),
  );
});

// The captain's words: "make sure it's performant". A read whose answer can show nothing is not repeated.
const PAST_A_ROUND_MS = 4_500;
const pastARound = () => new Promise((resolve) => setTimeout(resolve, PAST_A_ROUND_MS));
test.each<[string, BuildWaits]>([
  [
    "one computer",
    {
      ok: true,
      computers: [{ id: "this-mac", name: "Kestrel", waiting: 5 }],
      builds: ["this-mac"],
    },
  ],
  ["no menu", { ok: false, reason: "no-menu" }],
])(
  "with %s the card asks once, and again only when the window is seen again",
  async (_name, said) => {
    const { waits } = await planShown();
    const asked = waits.count();
    waits.answer(said);
    await pastARound();
    expect(waits.count()).toBe(asked);
    seenAgain();
    expect(waits.count()).toBe(asked + 1);
    waits.answer(said);
    await pastARound();
    expect(waits.count()).toBe(asked + 1);
  },
);

test("a home from before the waits is never asked for them", async () => {
  const { waits } = await planShown({
    role: "view",
    deviceId: "dev-air",
    name: "Kestrel",
    address: "192.0.2.4:4710",
    joinedAt: 1_798_000_000_000,
    contact: "in-reach",
    readOnly: null,
    heardAt: 1_798_000_000_000,
    caughtUp: 0,
    buildMenu: true,
  });
  await userEvent.click(inShown("[data-build-menu]"));
  await userEvent.hover(await shown("computer"));
  await shown("computer:cloud");
  expect(wait("this-mac")).toBe(m.buildMenuWaitUnknown());
  expect(waits.count()).toBe(0);
});
