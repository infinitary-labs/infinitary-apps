import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Worker } from "@playwright/test";
import { expect, it } from "vitest";
import manifest from "../src/chromeExtension/manifest.json";
import { hostEnv } from "../src/core/hostEnv";
import { EXTENSION_ID, STORE_PAGE } from "../src/shared/ownChrome/wire";
import { commandChromiumOptions } from "./helpers/browserChromiumTemp";
import { ownChromeProgram } from "./helpers/ownChromeRig";
import { type ChannelWorkflow, loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

/** The locale codes Chrome takes (https://developer.chrome.com/docs/extensions/reference/api/i18n#locales). */
const CHROME_LOCALES = new Set(
  (
    "ar am bg bn ca cs da de el en en_AU en_GB en_US es es_419 et fa fi fil fr gu he hi hr hu id it ja kn ko " +
    "lt lv ml mr ms nl no pl pt_BR pt_PT ro ru sk sl sr sv sw ta te th tr uk vi zh_CN zh_TW"
  ).split(" "),
);

function storeUpload() {
  const workflow = loadYamlFile(".github/workflows/release.yml") as ChannelWorkflow;
  const steps = workflow.jobs["share-page"]?.steps ?? [];
  const folder = scratchDir("infinitary-chrome-store-");
  const archive = join(folder, "infinitary-chrome-extension.zip");
  const env = hostEnv({ RUNNER_TEMP: folder });
  const build = steps.find((step) => step.name === "Build the Chrome Web Store upload")?.run;
  if (!build) throw new Error("The release workflow has no Chrome Web Store build command");
  expect(steps).toContainEqual(
    expect.objectContaining({
      with: expect.objectContaining({
        name: "chrome-web-store",
        path: `${"$"}{{ runner.temp }}/infinitary-chrome-extension.zip`,
      }),
    }),
  );
  execFileSync("bash", ["-e", "-c", build], { env });
  return { archive, env };
}

it("builds a Store upload without the unpacked key and checks the identity used by the app", () => {
  const { archive, env } = storeUpload();
  const unzip = (args: string[]) => execFileSync("unzip", args, { encoding: "utf8", env }).trim();
  const { key, ...rest } = manifest;
  expect(JSON.parse(unzip(["-p", archive, "manifest.json"]))).toEqual(rest);
  const disclosures = readFileSync("packaging/chrome-web-store/privacy.md", "utf8");
  expect(
    [...disclosures.matchAll(/^\| `([^`]+)` \|/gm)].map(([, permission]) => permission),
  ).toEqual(manifest.permissions);
  const languages = readdirSync("src/shared/i18n/messages").sort();
  const listings = "packaging/chrome-web-store/listing";
  expect(readdirSync(listings).sort()).toEqual(languages.map((language) => `${language}.md`));
  for (const language of languages) {
    const locale = join("src/shared/i18n/messages", language);
    const words = (area: string) => JSON.parse(readFileSync(join(locale, `${area}.json`), "utf8"));
    const settings = words("settings");
    const browser = words("card");
    const listing = readFileSync(join(listings, `${language}.md`), "utf8");
    expect(listing, language).toMatch(/^Infinitary\n\n\S/);
    for (const label of [
      words("shell").shellTopBarSettings,
      settings.settingsIntegrationsTitle,
      settings.settingsOwnChromeUse,
      browser.cardBrowserStop,
      browser.cardBrowserTakeControl,
    ]) {
      expect(listing, `${language} listing`).toContain(label);
    }
  }
  const files = unzip(["-Z1", archive]).split("\n");
  expect(files).toEqual(
    expect.arrayContaining([
      "manifest.json",
      "worker.js",
      "icon.png",
      "_locales/en/messages.json",
      "_locales/zh_TW/messages.json",
    ]),
  );
  expect(
    files.every((file) =>
      /^(manifest\.json|worker\.js|icon\.png|_locales\/[^/]+\/messages\.json)$/.test(file),
    ),
  ).toBe(true);
  const folders = files.flatMap((file) => /^_locales\/([^/]+)\//.exec(file)?.[1] ?? []);
  expect(folders).toHaveLength(languages.length);
  expect(
    folders.filter((folder) => !CHROME_LOCALES.has(folder)),
    "language folders Chrome does not know",
  ).toEqual([]);
  expect(unzip(["-p", archive, "worker.js"])).toContain("chrome.alarms.onAlarm.addListener");
  const keyBytes = createHash("sha256").update(Buffer.from(key, "base64")).digest();
  const letters = "abcdefghijklmnop";
  const identity = Array.from(
    keyBytes.subarray(0, 16),
    (byte) => letters.charAt(byte >> 4) + letters.charAt(byte & 15),
  ).join("");
  expect(EXTENSION_ID).toBe(identity);
  expect(STORE_PAGE).toBe(`https://chromewebstore.google.com/detail/${identity}`);
  const icon = execFileSync("unzip", ["-p", archive, "icon.png"], { env });
  expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([128, 128]);
  expect(icon).toEqual(readFileSync("packaging/build/linux-icons/128x128.png"));
});

// The normal release contract has no installed-browser dependency. The local Store proof names test Chrome explicitly.
if (ownChromeProgram) {
  it("starts the exact Store upload worker in a disposable Chrome profile", async () => {
    const { archive, env } = storeUpload();
    const extension = scratchDir("infinitary-unzipped-store-upload-");
    execFileSync("unzip", ["-q", archive, "-d", extension], { env });
    const profile = scratchDir("infinitary-store-chrome-profile-");
    // Observe Chrome's worker directly: a key-free upload cannot join the native relay.
    const context = await chromium.launchPersistentContext(
      profile,
      commandChromiumOptions({
        executablePath: ownChromeProgram,
        headless: true,
        timeout: 5_000,
        ignoreDefaultArgs: ["--disable-extensions"],
        args: [
          `--load-extension=${extension}`,
          "--use-mock-keychain",
          "--password-store=basic",
          "--host-resolver-rules=MAP * ~NOTFOUND",
        ],
      }),
    );
    try {
      const storeWorker = (worker: Worker) =>
        /^chrome-extension:\/\/[a-p]{32}\/worker\.js$/.test(worker.url());
      const worker =
        context.serviceWorkers().find(storeWorker) ??
        (await context.waitForEvent("serviceworker", { predicate: storeWorker, timeout: 6_000 }));
      await expect
        .poll(
          () =>
            worker.evaluate(
              '(async () => [chrome.runtime.getManifest().version, (await chrome.alarms.get("connect"))?.name])()',
            ),
          { timeout: 2_000 },
        )
        .toEqual([manifest.version, "connect"]);
    } finally {
      await context.close();
    }
  }, 15_000);
}
