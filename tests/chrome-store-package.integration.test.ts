import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import manifest from "../src/chromeExtension/manifest.json";
import { hostEnv } from "../src/core/hostEnv";
import { EXTENSION_ID, STORE_PAGE } from "../src/shared/ownChrome/wire";
import { type ChannelWorkflow, loadYamlFile } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

it("builds a Store upload without the unpacked key and checks the identity used by the app", () => {
  const workflow = loadYamlFile(".github/workflows/release.yml") as ChannelWorkflow;
  const steps = workflow.jobs["share-page"].steps ?? [];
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
  const unzip = (args: string[]) => execFileSync("unzip", args, { encoding: "utf8", env }).trim();
  const { key: _unpackedOnly, ...rest } = manifest;
  expect(JSON.parse(unzip(["-p", archive, "manifest.json"]))).toEqual(rest);
  const disclosures = readFileSync("packaging/chrome-web-store/privacy.md", "utf8");
  expect(
    [...disclosures.matchAll(/^\| `([^`]+)` \|/gm)].map(([, permission]) => permission),
  ).toEqual(manifest.permissions);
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
  expect(unzip(["-p", archive, "worker.js"])).toContain("chrome.alarms.onAlarm.addListener");
  expect(STORE_PAGE).toBe(`https://chromewebstore.google.com/detail/${EXTENSION_ID}`);
  const icon = execFileSync("unzip", ["-p", archive, "icon.png"], { env });
  expect([icon.readUInt32BE(16), icon.readUInt32BE(20)]).toEqual([128, 128]);
  expect(icon).toEqual(readFileSync("packaging/build/linux-icons/128x128.png"));
}, 5_000);
