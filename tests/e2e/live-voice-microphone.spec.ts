import { expect, type Page, test } from "@playwright/test";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import * as m from "../../src/shared/i18n/messages.generated";
import { seedGrokVoicePicked } from "../helpers/liveVoiceHome";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";
import { wipeWindowProfile } from "./windowProfile";

/**
 * Issue 3512: "I can choose a microphone, in the call and in Settings", and
 * "When the microphone in use goes away, the call moves to the Mac's new
 * input, or says it can no longer hear me". The microphones are Chromium's
 * made-up ones, which the engine opens and closes as it does real ones; only
 * their going away is staged, since a made-up one cannot be unplugged.
 * Dictation is off and the app's own permissions answer, so the names in
 * Settings are read before anything may open a microphone.
 */

const FIRST = "Fake Audio Input 1";
const SECOND = "Fake Audio Input 2";
const DEFAULT = "Fake Default Audio Input";

let launched: LaunchedApp | undefined;
let standIn: VoiceStandIn | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await standIn?.stop();
  standIn = undefined;
});

type Staged = { opened: MediaStreamTrack[]; gone: string[] };

/** Keeps every microphone the page opens, and leaves out of its list those a test takes away. */
const watchMicrophones = (page: Page) =>
  page.evaluate(() => {
    const staged: Staged = { opened: [], gone: [] };
    (window as unknown as { staged: Staged }).staged = staged;
    const media = navigator.mediaDevices;
    const open = media.getUserMedia.bind(media);
    const list = media.enumerateDevices.bind(media);
    media.getUserMedia = async (asked) => {
      const stream = await open(asked);
      staged.opened.push(...stream.getAudioTracks());
      return stream;
    };
    media.enumerateDevices = async () =>
      (await list()).filter((device) => !staged.gone.includes(device.label));
  });

/** The names of the microphones open now. */
const openNow = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { staged: Staged }).staged.opened
      .filter((track) => track.readyState === "live")
      .map((track) => track.label),
  );

/** Takes microphones away as an unplug does: off the list, and an open one's track ended. */
const unplug = (page: Page, labels: string[]) =>
  page.evaluate((gone) => {
    const { staged } = window as unknown as { staged: Staged };
    staged.gone = gone;
    for (const track of staged.opened) {
      if (track.readyState !== "live" || !gone.includes(track.label)) continue;
      track.stop();
      track.dispatchEvent(new Event("ended"));
    }
    navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  }, labels);

/** The app with a voice picked and dictation off, on `userDataDir`'s data. */
async function open(userDataDir: string, url: string): Promise<LaunchedApp> {
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    useAppMediaPermissions: true,
    env: { INFINITARY_LIVE_VOICE_GROK_URL: url },
  });
  launched = app;
  await app.page.evaluate(async () => {
    const { settings } = window.infinitary;
    await settings.setDictation({ ...(await settings.getDictation()), enabled: false });
  });
  await watchMicrophones(app.page);
  return app;
}

/** Settings' list of microphones for calls, opened from the window. */
async function microphonesInSettings({ app, page }: LaunchedApp) {
  await pressWindowKey(app, ",", ["meta"]);
  const tab = page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  const choice = page.getByRole("combobox", { name: m.settingsLiveVoiceMicrophone() });
  await expect(choice.locator("option")).toHaveText([m.uiCallMicDefault(), FIRST, SECOND]);
  return choice;
}

test("a microphone picked in Settings carries the call, another picked in the call takes over, and one that goes away gives way to the computer's input", async () => {
  standIn = new VoiceStandIn();
  const url = await standIn.start();
  const userDataDir = scratchDir("infinitary-live-voice-microphone-");
  seedGrokVoicePicked(userDataDir);
  const opened = await open(userDataDir, url);
  const { app, page } = opened;

  await test.step("pick the first microphone in Settings", async () => {
    const choice = await microphonesInSettings(opened);
    await focusOn(choice);
    await choice.selectOption({ label: FIRST });
    await expect(choice.locator("option:checked")).toHaveText(FIRST);
    await pressWindowKey(app, "Escape");
  });

  const row = page.locator('[data-call-row="live"]');
  const inCall = row.getByRole("combobox", { name: m.capturePickMicrophone() });

  await test.step("the call opens it, and moves to the one picked in its row", async () => {
    await pressWindowKey(app, "C", ["meta", "alt"]);
    await expect(row).toBeVisible();
    expect(await openNow(page)).toEqual([FIRST]);
    await focusOn(inCall);
    await inCall.selectOption({ label: SECOND });
    await expect.poll(() => openNow(page)).toEqual([SECOND]);
    expect(standIn?.closes).toBe(0);
  });

  await test.step("unplugged, it gives way to the computer's input, whose sound reaches the voice", async () => {
    await unplug(page, [SECOND]);
    await expect.poll(() => openNow(page)).toEqual([DEFAULT]);
    const before = standIn?.received.length ?? 0;
    await expect
      .poll(() =>
        standIn?.received
          .slice(before)
          .some(
            ({ audio }) => typeof audio === "string" && Buffer.from(audio, "base64").some(Boolean),
          ),
      )
      .toBe(true);
  });

  await test.step("with none left the call says so, and hears again once one is back", async () => {
    const lost = row.locator("[data-call-mic-lost]");
    await unplug(page, [DEFAULT, FIRST, SECOND]);
    await expect(lost).toHaveText(m.uiCallMicLost());
    await unplug(page, [SECOND]);
    await expect(lost).toHaveCount(0);
    expect(await openNow(page)).toEqual([DEFAULT]);
  });
});

/**
 * The maintainers' review of the fix: the pick "has to survive a fresh window
 * profile", as every other choice this app keeps does.
 */
test("a picked microphone outlives the window's own storage across a restart, and carries the next call", async () => {
  standIn = new VoiceStandIn();
  const url = await standIn.start();
  const userDataDir = scratchDir("infinitary-live-voice-microphone-kept-");
  seedGrokVoicePicked(userDataDir);

  const first = await open(userDataDir, url);
  const before = await microphonesInSettings(first);
  await focusOn(before);
  await before.selectOption({ label: SECOND });
  await expect(before.locator("option:checked")).toHaveText(SECOND);
  await first.close();
  expect(wipeWindowProfile(userDataDir)).toContain("Local Storage");

  const again = await open(userDataDir, url);
  const after = await microphonesInSettings(again);
  await expect(after.locator("option:checked")).toHaveText(SECOND);
  await pressWindowKey(again.app, "Escape");
  await pressWindowKey(again.app, "C", ["meta", "alt"]);
  await expect(again.page.locator('[data-call-row="live"]')).toBeVisible();
  expect(await openNow(again.page)).toEqual([SECOND]);
});
