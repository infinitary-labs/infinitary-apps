import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { copySignOptions, stampArchive, stampVersion } from "../scripts/installer-copies";
import { releaseSignOptions } from "../scripts/sign-release-mac.mjs";
import { scratchDir } from "./helpers/scratchDirs";

// The captain's approved INF-17614 plan, part 2: the installer check packages
// its app once and sets each version in that app's files.
const require = createRequire(import.meta.url);
const { createPackageWithOptions, getRawHeader, uncache } = require(
  require.resolve("@electron/asar", { paths: [require.resolve("electron-builder")] }),
) as {
  createPackageWithOptions: (
    source: string,
    target: string,
    options: { unpackDir: string },
  ) => Promise<void>;
  getRawHeader: (archive: string) => { headerString: string };
  uncache: (archive: string) => void;
};
const plist = createRequire(
  require.resolve("app-builder-lib/package.json", { paths: [require.resolve("electron-builder")] }),
)("plist") as { parse: (text: string) => unknown; build: (value: unknown) => string };
const root = join(import.meta.dirname, "..");
const versions = Object.values(
  JSON.parse(readFileSync(join(root, "tests/fixtures/installed-updates/versions.json"), "utf8")),
) as string[];
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** The archive the packaging library writes for the project's package.json at `version`, among packed files on both sides of it and an unpacked one. */
async function packaged(folder: string, version: string): Promise<string> {
  const source = join(folder, `source-${version}`);
  mkdirSync(join(source, "out/main"), { recursive: true });
  mkdirSync(join(source, "node_modules/better-sqlite3"), { recursive: true });
  mkdirSync(join(source, "zz"));
  copyFileSync(join(root, "README.md"), join(source, "out/main/index.js"));
  copyFileSync(join(root, "LICENSE"), join(source, "node_modules/better-sqlite3/LICENSE"));
  copyFileSync(join(root, "NOTICE"), join(source, "zz/NOTICE"));
  writeFileSync(join(source, "package.json"), JSON.stringify({ ...manifest, version }, null, 2));
  const archive = join(folder, `${version}.asar`);
  await createPackageWithOptions(source, archive, { unpackDir: "node_modules/better-sqlite3" });
  return archive;
}

it("stamps every fixture version onto every other as the archive packaging it writes", async () => {
  const folder = scratchDir("inf-installer-copies-");
  const archives = new Map<string, string>();
  for (const version of versions) archives.set(version, await packaged(folder, version));
  const copy = join(folder, "copy.asar");
  let pairs = 0;
  for (const from of archives.values()) {
    for (const [version, expected] of archives) {
      cpSync(from, copy);
      const hash = stampArchive(copy, version);
      expect(readFileSync(copy).equals(readFileSync(expected)), `${from} to ${version}`).toBe(true);
      uncache(expected);
      expect(hash).toBe(
        createHash("sha256").update(getRawHeader(expected).headerString).digest("hex"),
      );
      pairs++;
    }
  }
  expect(pairs).toBe(25);
});

it("names the version and the archive's new digest in every Info.plist packaging writes them to", async () => {
  const folder = scratchDir("inf-installer-copies-");
  const app = join(folder, "Infinitary.app");
  const helpers = ["", " (GPU)", " (Plugin)", " (Renderer)"].map(
    (helper) => `Contents/Frameworks/Infinitary Helper${helper}.app/Contents/Info.plist`,
  );
  // The universal merge names the digest in frameworks and packed source files too.
  const others = [
    "Contents/Frameworks/Squirrel.framework/Versions/A/Resources/Info.plist",
    "Contents/Resources/self-source/ios/Infinitary/Info.plist",
  ];
  const archiveKey = "Resources/app.asar";
  const info = (number: string, hash: string, short?: string) => ({
    CFBundleVersion: number,
    ...(short && { CFBundleShortVersionString: short }),
    ElectronAsarIntegrity: { [archiveKey]: { algorithm: "SHA256", hash } },
  });
  const write = (file: string, value: unknown) => {
    mkdirSync(dirname(join(app, file)), { recursive: true });
    writeFileSync(join(app, file), plist.build(value));
  };
  const read = (file: string) => plist.parse(readFileSync(join(app, file), "utf8"));
  write("Contents/Info.plist", info("0.5.0", "old", "0.5.0"));
  for (const file of helpers) write(file, info("0.5.0", "old"));
  for (const file of others) write(file, info("17", "old", "1.2"));
  mkdirSync(join(app, "Contents/Resources"), { recursive: true });
  cpSync(await packaged(folder, "0.5.0-alpha.9"), join(app, "Contents", archiveKey));
  const target = await packaged(folder, "0.5.1-alpha.11");
  const hash = createHash("sha256").update(getRawHeader(target).headerString).digest("hex");

  stampVersion(app, "0.5.1-alpha.11");

  expect(read("Contents/Info.plist")).toEqual(info("0.5.1", hash, "0.5.1"));
  for (const file of helpers) expect(read(file), file).toEqual(info("0.5.1", hash));
  for (const file of others) expect(read(file), file).toEqual(info("17", hash, "1.2"));

  rmSync(join(app, helpers[1] ?? ""));
  expect(() => stampVersion(app, "0.5.0")).toThrow("Infinitary Helper (GPU).app");
});

it("signs a copy's files with the options electron-builder chose for the packaged app's", () => {
  const app = "/build/0.5.0-alpha.9/mac-universal/Infinitary.app";
  const copy = "/build/0.5.0/mac-universal/Infinitary.app";
  // As electron-builder's own: the app's entitlements by its exact path, and
  // plug-ins skipped by where they sit after the app's path.
  const options = releaseSignOptions(
    copySignOptions(
      {
        app,
        identity: "0123456789ABCDEF",
        ignore: (file: string) => file.startsWith("/Contents/PlugIns", app.length),
        optionsForFile: (file: string) => ({
          entitlements: file === app ? "app.plist" : "inherit.plist",
        }),
      },
      copy,
    ),
  );
  expect(options.app).toBe(copy);
  expect(options.identity).toBe("0123456789ABCDEF");
  const requirements = expect.stringContaining("designated => ");
  expect(options.optionsForFile(copy)).toEqual({ entitlements: "app.plist", requirements });
  expect(options.optionsForFile(`${copy}/Contents/MacOS/Infinitary Background`)).toEqual({
    entitlements: "inherit.plist",
    requirements,
  });
  expect(options.optionsForFile(`${copy}/Contents/Frameworks/Infinitary Helper.app`)).toEqual({
    entitlements: "inherit.plist",
  });
  const ignore = options.ignore as (file: string) => boolean;
  expect(ignore(`${copy}/Contents/PlugIns/one.kext`)).toBe(true);
  expect(ignore(`${copy}/Contents/MacOS/Infinitary`)).toBe(false);
});
