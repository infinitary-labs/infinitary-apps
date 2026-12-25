#!/usr/bin/env node
// electron-builder's `mac.sign` hook for the release (electron-builder.yml).
//
// It signs as electron-builder's own signer would, with two differences. First,
// the files signed under the app's identifier get an explicit designated
// requirement naming every team in packaging/release-identity.json
// (src/shared/releaseRequirement.ts). Squirrel.Mac installs an update only when
// it satisfies the running copy's designated requirement, so a copy signed this
// way accepts the next team's release.
//
// Those files are the app bundle and the background file beside its main
// executable, which carries the app's bundle id (scripts/place-mac-app-launcher.mjs)
// and needs the app's designated requirement too, so the Keychain and macOS's
// permissions take a run from it for the app itself (scripts/verify-app.sh
// checks both).
//
// The main executable needs nothing of its own: signing the bundle replaces its
// signature with the bundle's. A helper, framework or other nested executable
// has its own identifier, so the requirement would leave each one failing it
// and `codesign --verify --strict`. electron-builder's `mac.requirements` would
// apply one requirement to every file it signs, which is why this is a hook.
//
// Second, it signs only code: osx-sign asks codesign for a signature on every
// binary file it finds, pictures and fonts included, each with its own Apple
// timestamp and kept in the file's extended attributes. The app's bundled
// source made that thousands of requests, minutes of each release. The bundle
// that holds a data file seals its bytes, so the file needs no signature of
// its own (docs/architecture.md section 10).

import { closeSync, openSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { RELEASE_DESIGNATED_REQUIREMENT } from "../src/shared/releaseRequirement.ts";
import { MAC_BACKGROUND_SUFFIX } from "./place-mac-app-launcher.mjs";

/**
 * electron-builder's signer (`@electron/osx-sign` behind its own retry), not a
 * dependency of this repo: reached through electron-builder, as
 * scripts/sign-local-mac.mjs reaches osx-sign.
 */
function resolveMacCodeSign() {
  const require = createRequire(import.meta.url);
  const electronBuilder = createRequire(require.resolve("electron-builder/package.json"));
  const appBuilderLib = createRequire(electronBuilder.resolve("app-builder-lib/package.json"));
  return appBuilderLib("app-builder-lib/out/codeSign/macCodeSign");
}

/** The first four bytes of a Mach-O file (Apple's mach-o/loader.h and fat.h): thin 32 and 64 bit, universal 32 and 64 bit, each in both byte orders. */
const MACH_O_MAGIC = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

/**
 * A Java class file opens with the universal magic too, then its format
 * version, 45 or more; a universal file has its count of chips there.
 */
const FIRST_JAVA_CLASS_VERSION = 45;

/**
 * Whether the signer's walk listed a file that is not code. It follows links,
 * as the walk does. A folder, such as an app or a framework, is not one, and
 * neither is a path with nothing at it, which codesign then refuses by name. A
 * file that cannot be read throws, so signing fails rather than skip code.
 */
function isDataFile(filePath) {
  if (!statSync(filePath, { throwIfNoEntry: false })?.isFile()) return false;
  const header = Buffer.alloc(8);
  const file = openSync(filePath, "r");
  try {
    readSync(file, header, 0, header.length, 0);
  } finally {
    closeSync(file);
  }
  const magic = header.readUInt32BE(0);
  if (!MACH_O_MAGIC.has(magic)) return true;
  return magic === 0xcafebabe && header.readUInt32BE(4) >= FIRST_JAVA_CLASS_VERSION;
}

/**
 * The signer's options: electron-builder's, with the requirement on the app
 * bundle and its background file, and every data file left out. The signer
 * names the bundle as it was given and each file inside it by its resolved
 * path. `ignore` stays one function: osx-sign 1.3.3 drops a list of them.
 */
export function releaseSignOptions(configuration) {
  const inheritedOptionsForFile = configuration.optionsForFile;
  const inheritedIgnore = configuration.ignore;
  const executables = join(resolve(configuration.app), "Contents", "MacOS");
  const signedAsApp = (filePath) =>
    filePath === configuration.app ||
    (dirname(filePath) === executables && filePath.endsWith(MAC_BACKGROUND_SUFFIX));
  return {
    ...configuration,
    ignore: (filePath) => Boolean(inheritedIgnore?.(filePath)) || isDataFile(filePath),
    optionsForFile: (filePath) => {
      const inherited = inheritedOptionsForFile ? inheritedOptionsForFile(filePath) : {};
      return signedAsApp(filePath)
        ? { ...inherited, requirements: `=${RELEASE_DESIGNATED_REQUIREMENT}` }
        : inherited;
    },
  };
}

export async function sign(configuration) {
  await resolveMacCodeSign().sign(releaseSignOptions(configuration));
}

export default sign;
