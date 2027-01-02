import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:https";
import { basename, join } from "node:path";
import { expect } from "@playwright/test";
import type { BuildsFile } from "../../src/core/update/releaseBuilds";
import { PUBLIC_RELEASE_NAMES, publicBuildsUrl } from "../../src/core/update/releaseSource";
import { buildDownloadUrl, releasesPageFor } from "../../src/core/update/updateChannels";
import * as m from "../../src/shared/i18n/messages.generated";
import { pressKey } from "../e2e/windowKeys";
import { type InstalledApp, installedExecutable } from "./installedApp";
import { alive, part } from "./stepInCard";

/**
 * Answers the release address on this machine with the installed AppImage
 * itself as its channel's next version. The check's own container sends that
 * address here and trusts `keys`, its certificate (scripts/check-linux-package.sh).
 */
async function startFeed(keys: string): Promise<{ version: string; close: () => void }> {
  const file = installedExecutable();
  const installed = process.env.INFINITARY_INSTALLED_VERSION ?? "";
  const version = installed.replace(/\d+$/, (last) => String(Number(last) + 1));
  const channel = installed.includes("-alpha.") ? "alpha" : "stable";
  const url = buildDownloadUrl(version, basename(file), PUBLIC_RELEASE_NAMES);
  const builds: BuildsFile = {
    schemaVersion: 1,
    channels: {
      [channel]: {
        version,
        releaseUrl: releasesPageFor(channel, PUBLIC_RELEASE_NAMES),
        sourceCommit: "0".repeat(40),
        systems: {
          linux: {
            [process.arch]: {
              appimage: {
                url,
                sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
              },
            },
          },
        },
      },
    },
  };
  const server = createServer(
    { key: readFileSync(join(keys, "key.pem")), cert: readFileSync(join(keys, "cert.pem")) },
    (request, response) => {
      if (request.url === new URL(publicBuildsUrl).pathname) response.end(JSON.stringify(builds));
      else if (request.url === new URL(url).pathname) {
        response.writeHead(200, { "Content-Length": statSync(file).size });
        createReadStream(file).pipe(response);
      } else response.writeHead(404).end();
    },
  );
  await new Promise<void>((listening, failed) => {
    server.once("error", failed);
    server.listen(443, "127.0.0.1", listening);
  });
  return {
    version,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** Updates the installed AppImage as its person does, from Settings, and answers once the app ended for it. */
export async function updateItself(app: InstalledApp, service: number, keys: string) {
  const before = statSync(installedExecutable()).ino;
  const feed = await startFeed(keys);
  try {
    expect(await app.page.evaluate(() => window.infinitary.update.check())).toMatchObject({
      latestVersion: feed.version,
      updateAvailable: true,
    });
    await part(app.page, "its person presses Install in Settings", async () => {
      await pressKey(app.page.getByRole("button", { name: "Settings", exact: true }), "Enter");
      await pressKey(app.page.getByRole("tab", { name: "General", exact: true }), "Enter");
      // One press downloads it, replaces the file and restarts the app.
      const row = app.page.locator('[data-setting="version"]');
      await pressKey(
        row.getByRole("button", { name: m.shellUpdateInstall(), exact: true }),
        "Enter",
      );
    });
    await expect.poll(() => alive(service), { timeout: 120_000 }).toBe(false);
  } finally {
    feed.close();
  }
  expect(statSync(installedExecutable()).ino).not.toBe(before);
}
