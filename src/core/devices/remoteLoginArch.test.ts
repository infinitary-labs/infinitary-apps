import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { remoteLoginWords } from "@shared/remoteLogin";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addChecked,
  closeEach,
  home,
  otherUser,
  server,
  THEIR_UID,
} from "../../../tests/helpers/remoteLoginHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SSH_SERVER_AVAILABLE } from "../../../tests/helpers/sshServer";
import { standInFirstmate, standInProgram } from "../../../tests/helpers/standInFirstmate";
import { writeInstalled } from "../helper/background";
import { BUILDS_FILE } from "../update/releaseBuilds";
import { buildDownloadUrl, buildUpdateTarget, publicTagFor } from "../update/updateChannels";
import { PACKAGE_CHANNEL_FILE, PACKAGE_TYPE_FILE } from "./archPackage";
import { FarBuilds } from "./farBuilds";
import { PublishedBuilds, publishedAssetName, standInTapFetch } from "./publishedBuilds";
import { UBUNTU_PACKAGE_BIN } from "./ubuntuPackage";

/**
 * Adding and updating a computer on which its person installed the Arch
 * package (docs/devices.md, "The Arch package"; issue #2492), over a real SSH
 * server (`tests/helpers/remoteLoginHome.ts`). Ubuntu's own way is
 * `remoteLoginUbuntu.test.ts`.
 */

// Real processes: sshd, ssh, curl and openssl, as in remoteLoginUbuntu.test.ts.
vi.setConfig({ testTimeout: 15_000 });

afterEach(closeEach);

const VERSION = "0.13.0";

describe.runIf(SSH_SERVER_AVAILABLE && process.platform === "linux")(
  "a computer with the Arch package, by its address",
  () => {
    /**
     * An x64 Omarchy computer, whose os-release names Arch only as what it is
     * built on, with the Arch package at `installed`, and a home at 0.13.0
     * whose release publishes that package's recipe and the AppImage.
     */
    async function archComputer(installed: string) {
      const sshd = await server();
      const them = otherUser();
      const record = join(scratchDir("infinitary-arch-record-"), "started");
      const app = standInFirstmate(record, THEIR_UID);
      const there = scratchDir("infinitary-arch-there-");
      const file = (name: string, text: string, mode = 0o644) => {
        writeFileSync(join(there, name), text, { mode });
        return join(there, name);
      };
      file(
        "uname",
        '#!/bin/sh\ncase "$1" in -m) echo x86_64;; -n) echo arch-box;; *) echo Linux;; esac\n',
        0o755,
      );
      file(
        "sudo",
        `#!/bin/sh\nprintf '%s\\n' "$*" >> '${join(there, "sudo-asked")}'\nexit 1\n`,
        0o755,
      );
      const packageAt = (version: string) =>
        file("channel", `{"schemaVersion":1,"channel":"alpha","version":"${version}"}\n`);
      const ssh = sshd.ssh({
        remote: { ...them.env, PATH: `${there}:/usr/bin:/bin:/usr/sbin:/sbin` },
        programs: {
          "/etc/os-release": file("os-release", "ID=omarchy\nID_LIKE=arch\n"),
          [UBUNTU_PACKAGE_BIN]: standInProgram(app),
          [PACKAGE_TYPE_FILE]: file("package-type", "arch\n"),
          [PACKAGE_CHANNEL_FILE]: packageAt(installed),
        },
      });

      const tap = scratchDir("infinitary-arch-release-");
      const tag = publicTagFor(VERSION);
      const appImage = publishedAssetName(VERSION, {
        system: "linux",
        chip: "x64",
        kind: "appimage",
      });
      if (!tag || !appImage) throw new Error("The fixture version is not publishable.");
      const recipeName = `infinitary-${VERSION}-linux-x64.PKGBUILD`;
      const recipe = {
        url: buildDownloadUrl(VERSION, recipeName),
        sha256: "a".repeat(64),
      };
      const { releaseUrl, sourceCommit } = buildUpdateTarget({
        version: VERSION,
        assetName: recipeName,
        sha256: recipe.sha256,
        sourceCommit: "affbc83e0b6ed93d40ca01e6d287823df02e7d39",
      });
      writeFileSync(
        join(tap, BUILDS_FILE),
        JSON.stringify({
          schemaVersion: 1,
          channels: {
            stable: {
              version: VERSION,
              releaseUrl,
              sourceCommit,
              systems: { linux: { x64: { arch: recipe } } },
            },
          },
        }),
      );
      mkdirSync(join(tap, tag));
      const bytes = readFileSync(app);
      writeFileSync(join(tap, tag, appImage), bytes);
      writeFileSync(
        join(tap, tag, `${appImage}.sha256`),
        `${createHash("sha256").update(bytes).digest("hex")}  ${appImage}\n`,
      );
      const at = await home({
        ssh,
        bundle: null,
        version: VERSION,
        builds: new FarBuilds({
          own: () => null,
          chip: "arm64",
          published: new PublishedBuilds({
            version: VERSION,
            dir: join(scratchDir("infinitary-arch-builds-"), "builds"),
            fetchImpl: standInTapFetch(tap),
          }),
        }),
      });
      return {
        at,
        them,
        address: sshd.address,
        recipe,
        packageAt,
        started: () => (existsSync(record) ? readFileSync(record, "utf8") : ""),
        /** What root was asked to run there, past the look's own question whether it may. */
        askedRoot: () =>
          readFileSync(join(there, "sudo-asked"), "utf8")
            .split("\n")
            .filter((line) => line && line !== "-n true"),
      };
    }

    it("joins from the package at this computer's version, and sends and installs nothing", async () => {
      const { at, them, address, started, askedRoot } = await archComputer(VERSION);
      const device = await addChecked(at.remote, address);
      expect(at.pairing.list()).toEqual([
        expect.objectContaining({ id: device.id, kind: "work", remoteLogin: address }),
      ]);
      expect(started()).toMatch(/^started: work join --from-home --agreed$/m);
      expect(started()).not.toContain("--fetched");
      expect(existsSync(join(them.work, "app"))).toBe(false);
      expect(askedRoot()).toEqual([]);
    });

    it("names the line that updates a package at another version, and starts and adds nothing", async () => {
      const { at, address, recipe, started } = await archComputer("0.12.0");
      const refused = await addChecked(at.remote, address).catch((error: unknown) => error);
      expect(refused).toMatchObject({
        refusal: "failed",
        lines: [
          "A package manager installed it there, so update it there with that package manager.",
          expect.stringMatching(/ask someone who can install software there to run this line: /i),
        ],
      });
      const line = (refused as { lines: string[] }).lines[1];
      expect(line).toContain(recipe.url);
      expect(line).toContain(recipe.sha256);
      expect(line).toContain("makepkg -si");
      expect(started()).toBe("");
      expect(at.pairing.list()).toEqual([]);
    });

    it("leaves its work alone until the person there updated the package, then starts it from that", async () => {
      const { at, address, packageAt, started, askedRoot } = await archComputer(VERSION);
      const device = await addChecked(at.remote, address);
      const pause = vi.fn(async () => {});
      packageAt("0.12.0");
      await expect(at.remote.update(device.id, { pause })).rejects.toMatchObject({
        lines: [expect.anything(), expect.stringContaining("makepkg -si")],
      });
      expect(pause).not.toHaveBeenCalled();
      expect(started()).not.toContain("work update");

      packageAt(VERSION);
      await at.remote.update(device.id, { pause });
      expect(pause).toHaveBeenCalledOnce();
      expect(started()).toMatch(/^started: work update --from-home /m);
      expect(started()).not.toContain("--fetched");
      expect(at.said.at(-1)?.text).toBe(remoteLoginWords.updated(device, "running"));
      expect(askedRoot()).toEqual([]);
    });

    it("still sends the AppImage to work that runs from one, whatever package is installed", async () => {
      const { at, them, address, packageAt, started } = await archComputer(VERSION);
      const device = await addChecked(at.remote, address);
      writeInstalled(them.work, {
        app: join(them.work, "app", "infinitary.AppImage"),
        service: null,
      });
      packageAt("0.12.0");
      await at.remote.update(device.id);
      expect(started()).toMatch(/^started: work update --fetched \S+\.AppImage --from-home /m);
    });
  },
);
