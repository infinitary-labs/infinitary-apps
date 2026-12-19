import type { Card } from "@shared/cards";
import type { Appearance } from "@shared/preferences";
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useShellStore } from "../../src/renderer/src/app/store";
import { useCardSound } from "../../src/renderer/src/cards/playingSound";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Sound for new cards (issue #396: "a short sound on every new card", with a
 * switch that is off until turned on; the captain's picks: Glass fifth by
 * default, the other chimes in a list, and one chime for cards arriving
 * together). Turned on in Settings → Appearance by Tab and Space, a chime
 * picked from the list plays once, then each list of new cards plays the
 * chosen chime once, with a second of quiet after it that a wall clock set
 * back does not stretch; a revision, a quiet moment, a window without audio
 * and the switch turned off play none.
 * The window counts what it played on the document (src/renderer/src/cards/newCardSound.ts).
 */

const TITLES = [
  "Nightly build passed",
  "Release notes drafted",
  "Docs site deployed",
  "Two crewmates finished",
  "Merge queue cleared",
  "Review comments answered",
  "Disk space is low",
  "Translations updated",
  "Sign-in renewed",
  "Backup finished",
  "Weekly report ready",
  "Flaky test fixed",
];

const root = () => document.documentElement.dataset;
const sounds = () => root().newCardSounds ?? "0";
const switchOf = () =>
  document.querySelector<HTMLElement>('[data-setting="new-card-sound"] [role="switch"]');
const chimeList = () =>
  document.querySelector<HTMLSelectElement>('[data-setting="new-card-chime"] select');

/** Past any chime and the second of quiet after it, on the page's own clock. */
function afterTheQuiet(): void {
  vi.advanceTimersByTime(5_000);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("Sound for new cards chimes once per list of new cards, and only then", async () => {
  const home = subscribed(await seededHome({ titles: TITLES }));
  const listed = home["inf:cards:list"];
  if (!Array.isArray(listed) || listed.length !== TITLES.length)
    throw new Error("The seeded home read no notes");
  const notes = TITLES.map((title) => listed.find((card) => card.title === title) as Card);
  const bridge = fakeBridge({ ...home, "inf:cards:list": [notes[0] as Card] });
  bridge.answer("inf:cards:seen-update", { ok: true });
  const read = home["inf:settings:appearance:get"];
  if (!read || typeof read === "function") throw new Error("The home reads no appearance");
  let saved: Appearance = read;
  bridge.answer("inf:settings:appearance:get", () => saved);
  bridge.answer("inf:settings:appearance:set", (appearance) => {
    saved = appearance;
    return saved;
  });
  const arrive = (count: number, revise?: string) =>
    bridge.push(
      "inf:cards",
      notes
        .slice(0, count)
        .map((note) =>
          note.title === revise ? { ...note, body: `${note.body}<p>Again.</p>` } : note,
        ),
    );
  await openSize();
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLES[0], exact: true })).toBeVisible();

  // Section: off on a fresh install, so a new card plays nothing.
  arrive(2);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(2);
  expect(sounds()).toBe("0");

  // Section: Tab from the volume reaches the switch, and Space turns it on.
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Appearance", exact: true }));
  await expect.poll(() => switchOf()?.getAttribute("aria-checked")).toBe("false");
  expect(chimeList()?.value).toBe("glass");
  document.querySelector<HTMLElement>('[data-setting="ambient-volume"] input')?.focus();
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => document.activeElement === switchOf()).toBe(true);
  await userEvent.keyboard(" ");
  await expect.poll(() => switchOf()?.getAttribute("aria-checked")).toBe("true");
  await expect.poll(() => saved.newCardSound).toBe(true);

  // Section: Tab reaches the chime list; picking Small bell saves it and plays it once.
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => document.activeElement === chimeList()).toBe(true);
  await userEvent.selectOptions(chimeList() as HTMLSelectElement, "bell");
  await expect.poll(() => saved.newCardChime).toBe("bell");
  expect(root().newCardPreviews).toBe("1");
  expect(root().newCardChime).toBe("bell");
  await expect.element(page.getByText("One small struck bell.", { exact: true })).toBeVisible();
  expect(sounds()).toBe("0");
  await userEvent.keyboard("{Escape}");

  // Section: one new card plays the bell; two more within its quiet play nothing.
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  arrive(3);
  await expect.poll(sounds).toBe("1");
  expect(root().newCardChime).toBe("bell");
  arrive(5);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(5);
  expect(sounds()).toBe("1");

  // Section: after the quiet, a revision plays nothing, and two new cards together play once.
  afterTheQuiet();
  arrive(5, TITLES[1]);
  await expect.poll(() => useShellStore.getState().cards[1]?.body).toContain("Again.");
  expect(sounds()).toBe("1");
  // A wall clock set back an hour keeps no quiet: the quiet runs on the page's own clock.
  vi.setSystemTime(Date.now() - 3_600_000);
  arrive(7);
  await expect.poll(sounds).toBe("2");

  // Section: while a card's clip plays, or voice input listens, a new card plays nothing.
  afterTheQuiet();
  useCardSound.setState({ playing: true });
  arrive(8);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(8);
  useCardSound.setState({ playing: false });
  useShellStore.setState({ recording: true });
  arrive(9);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(9);
  useShellStore.setState({ recording: false });
  expect(sounds()).toBe("2");

  // Section: a window without audio plays nothing and keeps no quiet, so the
  // next card plays; a chime a newer build saved plays Glass fifth.
  afterTheQuiet();
  vi.stubGlobal(
    "AudioContext",
    class {
      constructor() {
        throw new DOMException("No audio output device", "NotSupportedError");
      }
    },
  );
  arrive(10);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(10);
  expect(sounds()).toBe("2");
  vi.unstubAllGlobals();
  useShellStore.setState({ newCardChime: "harp" });
  arrive(11);
  await expect.poll(sounds).toBe("3");
  expect(root().newCardChime).toBe("glass");

  // Section: with the switch off again, a new card plays nothing.
  afterTheQuiet();
  useShellStore.getState().setNewCardSound(false);
  await expect.poll(() => saved.newCardSound).toBe(false);
  arrive(12);
  await expect.poll(() => useShellStore.getState().cards.length).toBe(12);
  expect(sounds()).toBe("3");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
