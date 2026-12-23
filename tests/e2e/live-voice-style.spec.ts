import { expect, test } from "@playwright/test";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { GROK_VOICE_MODEL, GROK_VOICE_NAME } from "../../src/shared/liveVoice";
import { seedGrokVoicePicked } from "../helpers/liveVoiceHome";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * INF-16688's approved plan, from the captain's ask that people set "how fast
 * it talks and which voice it uses": How it sounds under the picked voice
 * sets a voice and a pace, the choice is saved apart from
 * the pick, and the next call's session opens with them in xAI's own fields
 * (docs/live-voice.md, "How it sounds"). The voice is the stand-in for xAI's
 * realtime address.
 */

let launched: LaunchedApp | undefined;
let standIn: VoiceStandIn | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await standIn?.stop();
  standIn = undefined;
});

/** The `session.update` each session of a call opened with, newest last. */
const setups = () =>
  (standIn?.received ?? [])
    .filter((message) => message.type === "session.update")
    .map(
      (message) => message.session as { voice?: string; audio?: { output?: { speed?: number } } },
    );

test("How it sounds sets Grok Voice's speaker and a slower pace, and the next call opens with both", async () => {
  standIn = new VoiceStandIn();
  const url = await standIn.start();
  const userDataDir = scratchDir("infinitary-live-voice-style-");
  seedGrokVoicePicked(userDataDir);
  launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_LIVE_VOICE_GROK_URL: url },
  });
  const app = launched;
  const { page } = app;

  await pressWindowKey(app.app, ",", ["meta"]);
  const tab = page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  const group = page.locator('[data-slot-group="live-voice"]');
  await expect(
    group.getByRole("radio", {
      name: m.settingsLiveVoiceLine({ model: GROK_VOICE_NAME, provider: "Grok" }),
    }),
  ).toHaveAttribute("aria-checked", "true");
  const sounds = group.getByRole("group", { name: m.settingsLiveVoiceStyleHeading() });

  await test.step("How it sounds opens at Standard on the voice calls used before", async () => {
    await expect(sounds).toBeVisible();
    const pace = sounds.getByRole("radiogroup", { name: m.settingsLiveVoiceStylePace() });
    await expect(
      pace.getByRole("radio", { name: m.settingsLiveVoicePaceStandard() }),
    ).toBeChecked();
    await expect(sounds.locator("[data-live-voice-speaker]")).toHaveValue("");
    const wait = sounds.getByRole("radiogroup", { name: m.settingsLiveVoiceStyleWait() });
    await expect(
      wait.getByRole("radio", { name: m.settingsLiveVoiceWaitStandard() }),
    ).toBeChecked();
    await expect(sounds.locator("[data-live-voice-style-note]")).toHaveCount(0);
  });

  await test.step("Slower is chosen from the keyboard and the voice Ara from its list, both saved apart from the pick", async () => {
    const slower = sounds.getByRole("radio", { name: m.settingsLiveVoicePaceSlower() });
    await focusOn(slower);
    await pressKey(slower, "Space");
    await expect(slower).toBeChecked();
    const speaker = sounds.locator("[data-live-voice-speaker]");
    await expect(speaker.locator("option").first()).toHaveText(
      m.settingsLiveVoiceSpeakerAbout({
        name: m.settingsLiveVoiceSpeakerStandard({ name: "Eve" }),
        about: "English",
      }),
    );
    // A native select's menu is the system's own, which Playwright cannot press keys in.
    await speaker.selectOption("ara");
    await expect(speaker).toHaveValue("ara");
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new SettingsStore(db).getLiveVoiceStyle()))
      .toEqual({
        version: 1,
        pace: "slower",
        wait: "standard",
        speakers: { [`xai/${GROK_VOICE_MODEL}`]: "ara" },
      });
    expect(readSavedData(userDataDir, (db) => new SettingsStore(db).getLiveVoice().pick)).toEqual({
      source: "xai",
      model: GROK_VOICE_MODEL,
    });
  });

  await test.step("the next call's session opens with the speaker and xAI's speed field", async () => {
    await focusOn(tab);
    await pressKey(tab, "Escape");
    await pressWindowKey(app.app, "C", ["meta", "alt"]);
    await expect.poll(() => setups().length).toBeGreaterThan(0);
    expect(setups()[0]).toMatchObject({ voice: "ara", audio: { output: { speed: 0.85 } } });
    await pressWindowKey(app.app, "C", ["meta", "alt"]);
    await expect.poll(() => standIn?.closes).toBe(1);
  });
});
