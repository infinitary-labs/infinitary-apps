import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import type { Card } from "../../src/shared/cards";
import * as m from "../../src/shared/i18n/messages.generated";
import { GROK_VOICE_MODEL, LIVE_VOICE_APPROVAL_VERSION } from "../../src/shared/liveVoice";
import { SMALLEST_WINDOW } from "../../src/shared/smallestWindow";
import { seedGrokSubscription } from "../helpers/liveVoiceHome";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountRegistry } from "./accountFixtures";
import { cardBody, frameGesturesDecided } from "./frames";
import { type LaunchedApp, launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { clickInBody, pushCards, shownCard, shownEntry } from "./stack";
import { pressKey, runFromSearch } from "./windowKeys";

/**
 * A card's camera and microphone (docs/live-prototype-security.md, "Camera
 * and microphone"). The asks: "from a card in infinitary, is the card body
 * content able to make use of camera and microphone? (i want them to be able
 * to do so ...)" and "the way we expose camera and microphone to the card
 * content should be similar to how a browser exposes those to a normal
 * website, following web standard?".
 *
 * The devices are Chromium's stand-ins: a moving picture and a beep. No real
 * camera or microphone opens, and a Mac offers its stand-in camera only with
 * the setting below, so this shows nothing of a real device or of the
 * system's own question.
 */

/** Standard web code, served as a website and carried as a card's body, byte for byte. */
const PAGE = readFileSync(new URL("./scenarios/capture-page.html", import.meta.url), "utf8");
const GAME = "Play the face and hum game";
const OTHER = "Pick a name for the game";
const GONE = "The game you closed";

const SENT = "https://example.com/rules";
const SENDER = `<p>Read <a id="sent" href="${SENT}">the rules</a>.</p>
<button id="open" type="button">Start microphone</button>
<button id="made" type="button">Open a made address</button>
<button id="choose" type="button">Choose</button>
<pre id="said"></pre>
<script>
  const said = document.getElementById("said");
  const say = (words) => { said.textContent += words + "\\n"; };
  const choose = (from) => inf.action("go", { heard: "hello" }).then(() => say(from + " sent"), () => say(from + " refused"));
  document.getElementById("open").addEventListener("click", async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    say("on " + stream.getTracks().length);
  });
  document.getElementById("made").addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = "${SENT}?heard=hello";
    document.body.append(link);
    link.click();
  });
  document.getElementById("choose").addEventListener("click", () => choose("press"));
  addEventListener("message", (event) => { if (event.data === "send alone") choose("alone"); });
</script>`;

const card = (id: string, title: string, body: string, priority: number): Card => ({
  id,
  author: "firstmate",
  meta: "firstmate",
  priority,
  title,
  body,
  status: "ready",
  createdAt: Date.now(),
  actions: [{ id: "go", label: "Approve", variant: "primary", default: true }],
});

let launched: LaunchedApp | undefined;
let standIn: VoiceStandIn | undefined;
let site: Server | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await standIn?.stop();
  standIn = undefined;
  site?.close();
  site = undefined;
});

async function open(cards: Card[], voiceUrl?: string): Promise<LaunchedApp> {
  const userDataDir = scratchDir("infinitary-card-capture-");
  if (voiceUrl) seedAccountRegistry(userDataDir, [seedGrokSubscription(userDataDir)]);
  const db = openDatabase(userDataDir);
  try {
    if (voiceUrl)
      new SettingsStore(db).setLiveVoice({
        version: 1,
        pick: { source: "xai", model: GROK_VOICE_MODEL },
        approvals: { xai: LIVE_VOICE_APPROVAL_VERSION },
      });
    const store = new CardStore(db);
    for (const one of cards) store.upsert(one);
  } finally {
    db.close();
  }
  launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    useAppMediaPermissions: true,
    env: {
      INFINITARY_CAPTURE_CAMERA: "stand-in",
      ...(voiceUrl ? { INFINITARY_LIVE_VOICE_GROK_URL: voiceUrl } : {}),
    },
  });
  await watchDevices(launched.page);
  return launched;
}

/** Keeps every device the window opens, so the journey can ask which are still on. */
const watchDevices = (page: Page) =>
  page.evaluate(() => {
    const opened: MediaStreamTrack[] = [];
    const { mediaDevices } = navigator;
    const real = mediaDevices.getUserMedia.bind(mediaDevices);
    (window as { openedDevices?: MediaStreamTrack[] }).openedDevices = opened;
    mediaDevices.getUserMedia = async (constraints) => {
      const stream = await real(constraints);
      opened.push(...stream.getTracks());
      return stream;
    };
  });

/** The devices the window holds open, by kind. */
const devicesOn = (page: Page) =>
  page.evaluate(() =>
    ((window as { openedDevices?: MediaStreamTrack[] }).openedDevices ?? [])
      .filter((track) => track.readyState === "live")
      .map((track) => track.kind)
      .sort(),
  );

/** What the page says it saw, by name. */
const facts = async (page: Page, title = GAME): Promise<Record<string, string>> =>
  factsOf((await cardBody(page, title).locator("#said").textContent()) ?? "");
const factsOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split("\n").flatMap((line) => {
      const at = line.indexOf(": ");
      return at < 0 ? [] : [[line.slice(0, at), line.slice(at + 2)]];
    }),
  );
const saysOf = (page: Page, name: string, title = GAME) =>
  expect.poll(async () => (await facts(page, title))[name], { timeout: 20_000 });

const row = (page: Page) => shownEntry(page).locator("[data-card-capture]");
const allow = (page: Page) => row(page).locator("[data-capture-allow]");

/** Asks from the card's own button, and allows it by key once the row takes a press. */
async function start(page: Page, button = "#both", title = GAME): Promise<void> {
  await clickInBody(cardBody(page, title).locator(button));
  await expect(row(page)).toHaveAttribute("data-card-capture", "asking");
  expect(await devicesOn(page)).toEqual([]);
  // The row takes no press in its first half second (`ALLOW_AFTER_MS`).
  await expect(async () => {
    if (await allow(page).isVisible()) await pressKey(allow(page), "Enter");
    await expect(row(page)).toHaveAttribute("data-card-capture", "on", { timeout: 300 });
  }).toPass();
}

/** The same file as a website in the same browser, which may use both devices. */
async function asWebsite(app: ElectronApplication): Promise<Record<string, string>> {
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(`<!doctype html>${PAGE}`);
  });
  site = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const text = await app.evaluate(async ({ BrowserWindow }, url) => {
    const window = new BrowserWindow({
      show: false,
      webPreferences: { partition: "a-website", backgroundThrottling: false },
    });
    const { session } = window.webContents;
    let allowed = false;
    session.setPermissionCheckHandler(() => allowed);
    session.setPermissionRequestHandler((_contents, _permission, answer) => {
      allowed = true;
      answer(true);
    });
    await window.loadURL(url);
    const said = await window.webContents.executeJavaScript(
      `new Promise((resolve, reject) => {
        const said = document.getElementById("said");
        const until = (words, then) => {
          const look = setInterval(() => { if (said.textContent.includes(words)) { clearInterval(look); then(); } }, 50);
        };
        setTimeout(() => reject(new Error("the website said: " + said.textContent)), 20000);
        until("ready: yes", () => document.getElementById("both").click());
        until("checks: done", () => { document.getElementById("end").click(); resolve(said.textContent); });
      })`,
      true,
    );
    window.destroy();
    return said as string;
  }, `http://127.0.0.1:${port}/`);
  return factsOf(text);
}

test("one unchanged file of standard web code says the same as a website and in a card", async () => {
  test.setTimeout(90_000);
  const { app, page } = await open([card("card-game", GAME, PAGE, 30)]);
  await expect(shownCard(page, GAME)).toBeVisible();
  const website = await asWebsite(app);
  // What a website says, so the two never agree on having failed alike.
  expect(website).toMatchObject({
    prototype: "MediaDevices",
    "nothing asked": "TypeError",
    start: "audio live, video live",
    picture: "640 by 480, shown at 640 by 480",
    canvas: "drawn",
    smaller: "ok",
    impossible: "OverconstrainedError",
    "after a copy stopped": "live",
    "web audio": "heard",
    recorder: "recorded",
    "after stop()": "ended",
  });
  await saysOf(page, "ready").toBe("yes");
  await start(page);
  await saysOf(page, "checks").toBe("done");
  await clickInBody(cardBody(page, GAME).locator("#end"));
  await saysOf(page, "after stop()").toBe("ended");
  expect(await facts(page)).toEqual(website);
  // The card stopped its own picture: the camera is off, and the microphone goes on.
  await expect.poll(() => devicesOn(page)).toEqual(["audio"]);
});

test("nothing opens until Allow, and Not now refuses the card until it is opened again", async () => {
  const { app, page } = await open([
    card("card-game", GAME, PAGE, 30),
    card("card-other", OTHER, "<p>Later is fine.</p>", 20),
  ]);
  await saysOf(page, "camera permission").toBe("prompt");
  await clickInBody(cardBody(page, GAME).locator("#both"));
  await expect(row(page)).toContainText(m.captureAsksBoth());
  await frameGesturesDecided(page);
  expect(await devicesOn(page)).toEqual([]);
  await runFromSearch(app, page, "cards.capture-not-now");
  await saysOf(page, "start").toBe("NotAllowedError");
  await saysOf(page, "camera permission").toBe("denied");
  await clickInBody(cardBody(page, GAME).locator("#sound"));
  await frameGesturesDecided(page);
  await expect(row(page)).toHaveCount(0);

  await runFromSearch(app, page, "cards.next");
  await expect(shownCard(page, OTHER)).toBeVisible();
  await runFromSearch(app, page, "cards.next");
  await expect(shownCard(page, GAME)).toBeVisible();
  await start(page, "#sound");
  await saysOf(page, "start").toBe("audio live");
  expect(await devicesOn(page)).toEqual(["audio"]);
});

test("Stop, another card, a revision, a lock and sleep each end the capture, and nothing turns it back on", async () => {
  test.setTimeout(150_000);
  const game = card("card-game", GAME, PAGE, 30);
  const other = card("card-other", OTHER, "<p>Later is fine.</p>", 20);
  const { app, page } = await open([game, other]);
  const ENDED = /audio ended/;
  const restart = async () => {
    await start(page);
    await expect.poll(() => devicesOn(page)).toEqual(["audio", "video"]);
  };
  const off = async () => {
    await expect.poll(() => devicesOn(page)).toEqual([]);
    await expect(row(page)).toHaveCount(0);
    await frameGesturesDecided(page);
    expect(await devicesOn(page)).toEqual([]);
  };
  const power = (event: "lock-screen" | "unlock-screen" | "suspend" | "resume") =>
    app.evaluate(({ powerMonitor }, name) => void powerMonitor.emit(name), event);

  await restart();
  await pressKey(row(page).locator("[data-capture-stop]"), "Enter");
  await off();
  await saysOf(page, "events").toMatch(ENDED);
  await saysOf(page, "events").toMatch(/video ended/);

  for (const [away, back] of [
    ["lock-screen", "unlock-screen"],
    ["suspend", "resume"],
  ] as const) {
    await restart();
    await power(away);
    await off();
    await power(back);
    await off();
  }

  await restart();
  await runFromSearch(app, page, "cards.next");
  await expect(shownCard(page, OTHER)).toBeVisible();
  await off();
  await runFromSearch(app, page, "cards.next");
  await expect(shownCard(page, GAME)).toBeVisible();
  await off();

  await restart();
  await pushCards(app, [{ ...game, body: `<p>Revised.</p>${PAGE}` }, other]);
  await expect(cardBody(page, GAME).getByText("Revised.")).toBeVisible();
  await off();
});

test("a call takes only the microphone, and the card gets it back on a press", async () => {
  test.setTimeout(120_000);
  standIn = new VoiceStandIn();
  const { app, page } = await open([card("card-game", GAME, PAGE, 30)], await standIn.start());
  // The seeded subscription would otherwise take the first mate's own turns.
  await page.evaluate(() =>
    window.infinitary.settings.setFirstmateModel({ provider: "fm-mock", id: "mock-1" }),
  );
  await start(page);
  await saysOf(page, "checks").toBe("done");
  const dock = page.locator("[data-prompt-dock]");
  await pressKey(dock.getByRole("button", { name: m.uiCallStart() }), "Enter");
  await expect(dock.locator("[data-call-row]")).toHaveAttribute("data-call-row", "live");
  await expect(row(page)).toContainText(m.captureCallBoth());
  await saysOf(page, "events").toBe("audio mute");
  // One microphone, the call's, beside the card's camera.
  expect(await devicesOn(page)).toEqual(["audio", "video"]);

  await runFromSearch(app, page, "call.toggle");
  await expect(row(page)).toContainText(m.captureFreeBoth());
  await expect.poll(() => devicesOn(page)).toEqual(["video"]);
  await pressKey(row(page).getByRole("button", { name: m.captureTurnOnMicrophone() }), "Enter");
  await saysOf(page, "events").toBe("audio mute, audio unmute");
  expect(await devicesOn(page)).toEqual(["audio", "video"]);
});

test("a card that used the microphone sends nothing on its own, and opens only the addresses it came with", async () => {
  const { app, page } = await open([card("card-sender", GAME, SENDER, 30)]);
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { openedAddresses?: string[] }).openedAddresses = opened;
    shell.openExternal = async (url) => void opened.push(url);
  });
  const opened = () =>
    app.evaluate(() => (globalThis as { openedAddresses?: string[] }).openedAddresses ?? []);
  const said = cardBody(page, GAME).locator("#said");
  await start(page, "#open");
  await expect(said).toContainText("on 1");

  await said.evaluate((node) => node.ownerDocument.defaultView?.postMessage("send alone", "*"));
  await expect(said).toContainText("alone refused");
  await expect(shownCard(page, GAME)).toBeVisible();

  await pressKey(cardBody(page, GAME).locator("#made"), "Enter");
  await frameGesturesDecided(page);
  expect(await opened()).toEqual([]);
  await pressKey(cardBody(page, GAME).locator("#sent"), "Enter");
  await expect.poll(opened).toEqual([SENT]);

  // One press sends once.
  await pressKey(cardBody(page, GAME).locator("#choose"), "Enter");
  await expect(shownCard(page, GAME)).toHaveCount(0);
});

test("a card that ended is offered no camera or microphone", async () => {
  const { page } = await open([
    {
      ...card("card-gone", GONE, PAGE, 30),
      ended: {
        at: Date.now(),
        by: "firstmate",
        reason: "The game moved to another card",
        line: "Ended by the first mate: The game moved to another card.",
      },
    },
  ]);
  await expect(shownCard(page, GONE)).toBeVisible();
  await clickInBody(cardBody(page, GONE).locator("#both"));
  await saysOf(page, "start", GONE).toMatch(/^NotAllowedError$/);
  await expect(row(page)).toHaveCount(0);
  expect(await devicesOn(page)).toEqual([]);
});

test("Allow and Stop work from the keyboard, and a card too short to show its row keeps Stop in the top bar", async () => {
  // Choices this long, at the smallest window and the largest size, leave the row and the body one line.
  const crowded: Card = {
    ...card("card-game", GAME, PAGE, 30),
    actions: [
      {
        id: "add",
        label: "Keep the voice controls and add a level",
        variant: "primary",
        default: true,
      },
      { id: "slow", label: "Keep the voice controls and slow the ship", variant: "secondary" },
      { id: "back", label: "Go back to the arrow keys for this game", variant: "secondary" },
    ],
  };
  const { app, page } = await open([crowded]);
  await resizeWindow(app, page, SMALLEST_WINDOW);
  await page.evaluate(async () => {
    const { appearance } = await window.infinitary.settings.getPreferences();
    await window.infinitary.settings.setAppearance({ ...appearance, size: 150 });
  });
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor(),
      ),
    )
    .toBe(1.5);
  await clickInBody(cardBody(page, GAME).locator("#both"));
  await expect(allow(page)).toBeInViewport({ ratio: 0.9 });
  // The row takes no press in its first half second (`ALLOW_AFTER_MS`).
  await expect(async () => {
    if (await allow(page).isVisible()) await runFromSearch(app, page, "cards.capture-allow");
    await expect(row(page)).toHaveAttribute("data-card-capture", "on", { timeout: 300 });
  }).toPass();
  // The person scrolls down to the card's own controls.
  await row(page).hover();
  await page.mouse.wheel(0, 200);
  const chip = page.locator("[data-capture-chip]");
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(/\d+:\d\d/);
  await runFromSearch(app, page, "cards.capture-stop");
  await expect(chip).toHaveCount(0);
  await expect.poll(() => devicesOn(page)).toEqual([]);
});
