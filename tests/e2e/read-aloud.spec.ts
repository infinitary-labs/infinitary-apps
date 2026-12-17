import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { DEFAULT_READ_SPEED } from "../../src/shared/preferences";
import { pointsAlong, windowDragAt } from "./dragRegions";
import { launchApp } from "./launch";
import { atRest } from "./layout";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { readSavedData } from "./savedData";
import {
  READ_FIRST,
  READ_PROMPT_MARKER,
  READ_SECOND,
  readAloudCards,
} from "./scenarios/readAloudCards";
import { settingRow } from "./settings";
import { showCard } from "./stack";
import { MAC_ONLY_TAG } from "./tags";
import { commandSearch, pressKey, pressWindowKey } from "./windowKeys";

/**
 * Reading a card aloud from the top bar (docs/read-aloud.md; the captain's
 * "great, lets get this built" on the native card reader spec). The voice is a
 * stand-in speech service that records each sentence and ends it when the
 * journey says, so the journey reads what the person reaches: the button, its
 * pill, the Settings rows and the sentences handed to the voice, never how
 * the speech sounds.
 */

const control = (page: Page) => page.locator("[data-reader-control]");
const button = (page: Page) => page.locator("[data-reader-control] > button");
const music = (page: Page) => page.evaluate(() => document.documentElement.dataset.ambientMusic);

/** Replaces the window's speech service with one local voice that waits for the journey to end each sentence. */
async function standInVoice(page: Page) {
  await page.evaluate(() => {
    const spoken: { text: string; rate: number }[] = [];
    const ends: (() => void)[] = [];
    const cancels = { n: 0 };
    class Utterance {
      voice: unknown = null;
      rate = 1;
      onend: (() => void) | null = null;
      onboundary: unknown = null;
      onerror: unknown = null;
      constructor(readonly text: string) {}
    }
    const voices = ["Stand-in one", "Stand-in two"].map((name, at) => ({
      name,
      voiceURI: `stand-in-${at}`,
      lang: "en-US",
      localService: true,
      default: at === 0,
    }));
    const service = {
      getVoices: () => voices,
      cancel: () => {
        cancels.n += 1;
      },
      addEventListener: () => {},
      speak: (utterance: Utterance) => {
        spoken.push({ text: utterance.text, rate: utterance.rate });
        ends.push(() => utterance.onend?.());
      },
    };
    Object.defineProperty(window, "speechSynthesis", { value: service, configurable: true });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      value: Utterance,
      configurable: true,
    });
    Object.assign(window, {
      standIn: { spoken, cancels, endOne: () => ends.pop()?.() },
    });
  });
}

type StandIn = {
  spoken: { text: string; rate: number }[];
  cancels: { n: number };
  endOne: () => void;
};
const cancelCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { standIn: StandIn }).standIn.cancels.n);
const spoken = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { standIn: StandIn }).standIn.spoken.map((s) => s.text),
  );
const spokenRates = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { standIn: StandIn }).standIn.spoken.map((s) => s.rate),
  );
const endSentence = (page: Page) =>
  page.evaluate(() => (window as unknown as { standIn: StandIn }).standIn.endOne());

function savedRead(userDataDir: string) {
  return readSavedData(userDataDir, (db) => {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("read-aloud") as
      | { value: string }
      | undefined;
    return row ? JSON.parse(row.value) : undefined;
  });
}

test("the top bar button reads the card at the front, keeps the voice and speed, and a Settings switch turns it off", async () => {
  test.setTimeout(90_000);
  let launched = await launchApp({ withMockProvider: true, scenarios: [readAloudCards] });
  const { userDataDir, homeDir } = launched;
  try {
    const { page } = launched;
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${READ_PROMPT_MARKER}`);
    await input.press("Enter");
    await showCard(page, READ_FIRST.title);
    await standInVoice(page);

    // Off until the person turns it on: nothing is read, the button offers to start.
    await expect(button(page)).toHaveAccessibleName(m.shellReadAloudStart());
    expect(await spoken(page)).toEqual([]);

    // Pause needs a reading: with nothing read, command search shows it off with its reason.
    const search = commandSearch(page);
    await pressWindowKey(launched.app, "k", ["meta"]);
    await search.field.fill(m.commandReaderPause());
    const pause = search.row("reader.pause");
    await expect(pause).toHaveAttribute("aria-disabled", "true");
    await expect(pause.locator("[data-command-refusal]")).toHaveText(m.refuseNothingIsReading());
    await pressWindowKey(launched.app, "Escape");
    await expect(search.dialog).toHaveCount(0);

    // The music plays until the reader speaks.
    await page.locator("[data-ambient-control] > button").click();
    await expect.poll(() => music(page)).toBe("playing");
    // The music's open volume pill covers the reader's button while the pointer stays on it.
    await page.mouse.move(640, 500);

    await button(page).click();
    await expect(button(page)).toHaveAccessibleName(m.shellReadAloudStop());
    await expect.poll(() => spoken(page)).toEqual([READ_FIRST.title]);
    await expect.poll(() => music(page)).toBe("hushed");
    // The sentence being said is lit in the card, its first word the current one.
    await expect
      .poll(() =>
        page.evaluate(() => [...(CSS.highlights.get("inf-read-current") ?? [])].map(String)),
      )
      .toEqual([READ_FIRST.title.split(" ")[0]]);
    for (const [at, sentence] of READ_FIRST.sentences.entries()) {
      await endSentence(page);
      await expect.poll(() => spoken(page)).toHaveLength(at + 2);
      expect((await spoken(page)).at(-1)).toBe(sentence);
    }

    // The pill: speed and voice are the person's choice, kept for the next card and the next launch.
    await button(page).hover();
    const voiceName = control(page).locator("[data-reader-voice-name]");
    await expect(control(page).locator("[data-open]")).toHaveCount(1);
    await voiceName.click();
    await page.locator("[data-reader-voice-option='stand-in-1']").click();
    const speed = control(page).getByRole("slider", { name: m.shellReadAloudSpeed() });
    await pressKey(speed, "ArrowRight");
    await expect
      .poll(() => savedRead(userDataDir))
      .toMatchObject({
        on: true,
        voice: "stand-in-1",
        speed: DEFAULT_READ_SPEED + 0.25,
      });

    // The next card is read from its title, at the speed just chosen.
    await showCard(page, READ_SECOND.title);
    await expect.poll(async () => (await spoken(page)).at(-1)).toBe(READ_SECOND.title);
    await endSentence(page);
    await expect.poll(async () => (await spoken(page)).at(-1)).toBe(READ_SECOND.sentences[0]);
    expect((await spokenRates(page)).at(-1)).toBe(DEFAULT_READ_SPEED + 0.25);

    // Its key turns it off at once: the voice is not asked for another sentence and the marks go.
    const before = (await spoken(page)).length;
    const cancelsBefore = await cancelCount(page);
    await pressWindowKey(launched.app, "r", ["meta", "alt"]);
    // The key stops speech that is under way, not only the lighting.
    await expect.poll(() => cancelCount(page)).toBeGreaterThan(cancelsBefore);
    await expect(button(page)).toHaveAccessibleName(m.shellReadAloudStart());
    await expect.poll(() => page.evaluate(() => CSS.highlights.get("inf-read")?.size ?? 0)).toBe(0);
    await expect.poll(() => music(page)).toBe("playing");
    expect((await spoken(page)).length).toBe(before);
    await pressWindowKey(launched.app, "r", ["meta", "alt"]);
    await expect(button(page)).toHaveAccessibleName(m.shellReadAloudStop());

    await launched.close();
    launched = await launchApp({
      withMockProvider: true,
      scenarios: [readAloudCards],
      userDataDir,
      homeDir,
    });
    const again = launched.page;
    await standInVoice(again);
    await again.getByRole("button", { name: m.shellTopBarSettings(), exact: true }).click();
    await again.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }).click();
    const row = settingRow(again, "read-aloud").getByRole("switch");
    await expect(row).toHaveAttribute("aria-checked", "true");
    await expect(settingRow(again, "read-speed").getByRole("slider")).toHaveValue(
      String(DEFAULT_READ_SPEED + 0.25),
    );
    await row.click();
    await pressKey(
      again.getByRole("tab", { name: m.panelSettingsAppearance(), exact: true }),
      "Escape",
    );
    await expect(button(again)).toHaveAccessibleName(m.shellReadAloudStart());
    await expect.poll(() => savedRead(userDataDir)).toMatchObject({ on: false });
  } finally {
    await launched.close();
  }
});

/** The system's idle time as the app reads it: untouched for ten minutes, or someone back at the computer. */
function idleTime(app: ElectronApplication, someoneBack: boolean) {
  return app.evaluate(({ powerMonitor }, back) => {
    const since = Date.now();
    powerMonitor.getSystemIdleTime = back
      ? () => Math.floor(((Date.now() - since) % 3_000) / 1_000)
      : () => 600 + Math.floor((Date.now() - since) / 1_000);
  }, someoneBack);
}

/** The Mac telling the app its screens slept, as macOS posts it (tests/e2e/ambient-music.spec.ts). */
function screensSlept(app: ElectronApplication) {
  return app.evaluate(({ systemPreferences }) =>
    systemPreferences.postWorkspaceNotification("NSWorkspaceScreensDidSleepNotification", {}),
  );
}

// Nobody is at the computer, so a card that arrives is held, not spoken into the room.
test("a card that arrives while nobody is at the computer is not read", {
  tag: MAC_ONLY_TAG,
}, async () => {
  test.skip(process.platform !== "darwin", "only a Mac says its screens slept");
  test.setTimeout(90_000);
  const { app, page, close } = await launchApp({
    withMockProvider: true,
    scenarios: [readAloudCards],
    env: { INFINITARY_PRESENCE: "system" },
  });
  try {
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${READ_PROMPT_MARKER}`);
    await input.press("Enter");
    await showCard(page, READ_FIRST.title);
    await standInVoice(page);

    // The Mac running the journey may itself be locked or untouched; start with someone there.
    await app.evaluate(({ powerMonitor }) => powerMonitor.emit("unlock-screen"));
    await idleTime(app, true);
    // The music's player is how the journey sees the app read nobody at the computer.
    await page.locator("[data-ambient-control] > button").click();
    await expect.poll(() => music(page)).toBe("playing");
    await idleTime(app, false);
    await screensSlept(app);
    await expect.poll(() => music(page)).toBe("away");
    await page.mouse.move(640, 500);

    await button(page).click();
    await expect(button(page)).toHaveAccessibleName(m.shellReadAloudStop());
    await showCard(page, READ_SECOND.title);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await spoken(page)).toEqual([]);

    // Someone is back: the front card is read.
    await idleTime(app, true);
    await expect.poll(() => spoken(page)).toEqual([READ_SECOND.title]);
  } finally {
    await close();
  }
});

// The top bar drags the window, and the open pill must not take the strip over.
test("the open pill leaves the top bar's drag strip to the window", async () => {
  const { page, close } = await launchApp({ withMockProvider: true });
  try {
    await page.mouse.move(12, 100);
    await button(page).hover();
    const name = control(page).locator("[data-reader-voice-name]");
    await expect(control(page).locator("[data-open]")).toHaveCount(1);
    await atRest(name);
    const start = await button(page).boundingBox();
    const pill = await name.boundingBox();
    if (!start || !pill) throw new Error("The reader pill is not drawn");
    const centre = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
    const way = pointsAlong(centre, { x: pill.x + 1, y: centre.y }, 11);
    expect(await windowDragAt(page, way)).toEqual(way.map(() => false));
  } finally {
    await close();
  }
});
