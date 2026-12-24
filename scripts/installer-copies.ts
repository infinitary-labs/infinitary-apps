import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { type MacSignConfiguration, sign as signRelease } from "./sign-release-mac.mjs";

const require = createRequire(import.meta.url);
const appBuilderLib = createRequire(
  createRequire(require.resolve("electron-builder/package.json")).resolve(
    "app-builder-lib/package.json",
  ),
);
/** The property list library electron-builder writes each Info.plist with, so a stamped one reads the same. */
const plist = appBuilderLib("plist") as {
  parse: (text: string) => unknown;
  build: (value: unknown) => string;
};

const FIXTURE_VERSIONS = join(
  import.meta.dirname,
  "../tests/fixtures/installed-updates/versions.json",
);

type ArchiveFile = {
  size: number;
  offset?: string;
  integrity?: { algorithm: string; hash: string; blockSize: number; blocks: string[] };
};
type ArchiveFolder = { files: Record<string, ArchiveFile | ArchiveFolder> };
type InfoPlist = Record<string, unknown> & {
  ElectronAsarIntegrity?: Record<string, { algorithm: string; hash: string }>;
};

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** An app's numeric version, which its Info.plist files carry: an alpha's has no suffix. */
const numericVersion = (version: string) => version.split("-")[0] ?? version;

/**
 * Writes `version` into an archive's own package.json and returns the SHA-256 of
 * its new header, which the app's Info.plist must name for Electron to open it.
 * The archive is what packaging that version would have written: every file
 * after package.json moves by its change in length, and nothing else changes.
 */
export function stampArchive(archive: string, version: string): string {
  const bytes = readFileSync(archive);
  // Two Chromium pickles: the header pickle's length, then the header as a
  // length-prefixed string padded to four bytes. File offsets count from its end.
  const headerEnd = 8 + bytes.readUInt32LE(4);
  const header = JSON.parse(
    bytes.toString("utf8", 16, 16 + bytes.readInt32LE(12)),
  ) as ArchiveFolder;
  const entry = header.files["package.json"];
  if (!entry || "files" in entry || entry.offset === undefined || !entry.integrity)
    throw new Error(`${archive} packs no package.json with a digest`);
  const start = Number(entry.offset);
  const end = start + entry.size;
  const manifest = Buffer.from(
    JSON.stringify(
      { ...JSON.parse(bytes.toString("utf8", headerEnd + start, headerEnd + end)), version },
      null,
      2,
    ),
  );
  if (manifest.length > entry.integrity.blockSize)
    throw new Error(`${archive}'s package.json is longer than one digest block`);
  const moved = manifest.length - entry.size;
  const move = (folder: ArchiveFolder) => {
    for (const file of Object.values(folder.files)) {
      if ("files" in file) move(file);
      else if (file.offset !== undefined && Number(file.offset) >= end)
        file.offset = String(Number(file.offset) + moved);
    }
  };
  move(header);
  entry.size = manifest.length;
  entry.integrity.hash = sha256(manifest);
  entry.integrity.blocks = [entry.integrity.hash];

  const text = Buffer.from(JSON.stringify(header));
  const padded = Math.ceil(text.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + padded, 4);
  head.writeUInt32LE(4 + padded, 8);
  head.writeInt32LE(text.length, 12);
  text.copy(head, 16);
  writeFileSync(
    archive,
    Buffer.concat([
      head,
      bytes.subarray(headerEnd, headerEnd + start),
      manifest,
      bytes.subarray(headerEnd + end),
    ]),
  );
  return sha256(text);
}

/** Makes an unsigned packaged app the one electron-builder packages at `version`. */
export function stampVersion(app: string, version: string): void {
  const number = numericVersion(version);
  const hash = stampArchive(join(app, "Contents/Resources/app.asar"), version);
  const versioned = new Map([["Contents/Info.plist", true]]);
  for (const helper of ["", " (GPU)", " (Plugin)", " (Renderer)"])
    versioned.set(
      `Contents/Frameworks/Infinitary Helper${helper}.app/Contents/Info.plist`,
      false,
    );
  // The universal merge names the archive's digest in every Info.plist in the
  // app, frameworks and packed source files included, not only the app's own.
  for (const entry of readdirSync(app, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== "Info.plist") continue;
    const file = join(entry.parentPath, entry.name);
    const info = plist.parse(readFileSync(file, "utf8")) as InfoPlist;
    const archive = info.ElectronAsarIntegrity?.["Resources/app.asar"];
    if (!archive) throw new Error(`${file} names no digest for the app's archive`);
    archive.hash = hash;
    const isApp = versioned.get(relative(app, file));
    if (isApp !== undefined) info.CFBundleVersion = number;
    if (isApp) info.CFBundleShortVersionString = number;
    versioned.delete(relative(app, file));
    writeFileSync(file, plist.build(info));
  }
  if (versioned.size > 0)
    throw new Error(`${app} has no ${[...versioned.keys()].join(" or ")}`);
}

/** Where a version's app is kept: a folder of its own under `root`, as electron-builder lays out its output. */
export const copyPath = (root: string, version: string) =>
  join(root, version, "mac-universal/Infinitary.app");

/**
 * electron-builder's signing options for its own app, for a copy of that app.
 * It chooses each file's options by the path inside the app it packaged, so a
 * copy's files are asked for under that app's path.
 */
export function copySignOptions(
  configuration: MacSignConfiguration,
  copy: string,
): MacSignConfiguration {
  const { app, optionsForFile } = configuration;
  const ignore = configuration.ignore as ((file: string) => boolean) | undefined;
  const packaged = (file: string) =>
    file === copy || file.startsWith(`${copy}/`) ? app + file.slice(copy.length) : file;
  return {
    ...configuration,
    app: copy,
    ...(ignore && { ignore: (file: string) => ignore(packaged(file)) }),
    ...(optionsForFile && { optionsForFile: (file: string) => optionsForFile(packaged(file)) }),
  };
}

/**
 * electron-builder's `mac.sign` hook for the installer check
 * (scripts/build-installer-fixtures.sh): it packages the first version once, and
 * each other version is that app with its version changed. Every copy is then
 * signed whole by the release's own hook. The copies are signed at once, since
 * signing mostly waits for Apple's time server, one file after another.
 */
export async function sign(configuration: MacSignConfiguration): Promise<void> {
  const packaged = resolve(configuration.app);
  const root = resolve(packaged, "../../..");
  const versions = Object.values(
    JSON.parse(readFileSync(FIXTURE_VERSIONS, "utf8")) as Record<string, string>,
  );
  const copies = versions.map((version) => copyPath(root, version));
  if (copies[0] !== packaged) throw new Error(`${packaged} is not the first version's app`);
  for (const [index, version] of versions.entries()) {
    const copy = copies[index];
    if (!copy || index === 0) continue;
    mkdirSync(dirname(copy), { recursive: true });
    // A copy-on-write copy where the disk makes them, with every link, mode and
    // extended attribute kept; the installation receipt is an extended attribute.
    execFileSync("/bin/cp", ["-cRp", packaged, copy]);
    stampVersion(copy, version);
    console.log(`Made the ${version} copy from the ${versions[0]} build`);
  }
  await Promise.all(
    copies.map(async (copy, index) => {
      await signRelease(copySignOptions(configuration, copy));
      console.log(`Signed the ${versions[index]} copy`);
    }),
  );
}

export default sign;
