import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";
import { pickFrom, seededRandom } from "./helpers/seededRandom";

const root = join(import.meta.dirname, "..");

/**
 * INF-17887's approved plan, part 1: the release signs only code. The rule, over
 * a seeded generated app: codesign is asked to sign every Mach-O file, every
 * nested bundle and the app, once each, and never a data file, whatever any of
 * them is called.
 *
 * electron-builder's real signer runs, with a stand-in for `codesign` that only
 * records what it is asked: the same files are signed as in a release, and no
 * keychain is reached.
 */
describe("what the release signs", () => {
  const SEED = 0x51_60_c0_de;
  const FILES = 400;

  const require = createRequire(import.meta.url);
  const fsevents = createRequire(require.resolve("vite/package.json")).resolve("fsevents");
  /** A real universal library, installed on every platform. */
  const universal = readFileSync(join(dirname(fsevents), "fsevents.node"));
  /** Its one-chip libraries, each named by a 20-byte entry after the header's eight bytes: offset at 8, size at 12. */
  const thin = Array.from({ length: universal.readUInt32BE(4) }, (_, chip) => {
    const entry = 8 + chip * 20;
    const start = universal.readUInt32BE(entry + 8);
    return universal.subarray(start, start + universal.readUInt32BE(entry + 12));
  });
  const opening = (hex: string, rest: Buffer) => Buffer.concat([Buffer.from(hex, "hex"), rest]);
  // The other forms in Apple's mach-o/loader.h and fat.h, which no installed package ships.
  const otherForms = [
    "feedface",
    "cefaedfe",
    "feedfacf",
    "bebafeca02000000",
    "cafebabf00000002",
    "bfbafeca02000000",
  ].map((hex) => opening(hex, universal.subarray(hex.length / 2)));
  const code = [universal, ...thin, ...otherForms];

  const folderFiles = (folder: string, ending: string) =>
    readdirSync(join(root, folder))
      .filter((name) => name.endsWith(ending))
      .map((name) => readFileSync(join(root, folder, name)));
  const data = [
    ...folderFiles("src/renderer/src/design/assets/fonts", ".woff2"),
    ...folderFiles("docs-site/public/share", ".jpg"),
    readFileSync(join(root, "src/main/assets/trayIcon.png")),
    readFileSync(join(root, "packaging/build/icon.icns")),
    readFileSync(join(root, "README.md")),
    // A Java class file shares the universal magic: format 45 is the oldest, 69 is Java 25's.
    ...["cafebabe0000002d", "cafebabe00000045"].map((hex) => opening(hex, Buffer.alloc(64))),
    // Linux and Windows programs, which the Mac's codesign gives no Mach-O signature.
    opening("7f454c4602010100", Buffer.alloc(64)),
    opening("4d5a900003000000", Buffer.alloc(64)),
    // Mach-O bytes that do not open the file.
    opening("00", universal),
    Buffer.alloc(0),
    Buffer.from("00", "hex"),
    Buffer.from("cffaed", "hex"),
  ];

  const stems = [
    "Infinitary",
    "icon",
    "lib.so",
    "\u4f60\u597d",
    "a b (Renderer)",
    ".hidden",
    "feed",
  ];
  const endings = [
    "",
    ".png",
    ".md",
    ".node",
    ".dylib",
    ".json",
    ".webp",
    ".o",
    ".app",
    ".framework",
  ];

  // electron-builder replaces Error.prepareStackTrace for its whole process, so the hook runs in one of its own.
  const SIGN = `
    const [hook, app, entitlements] = process.argv.slice(1);
    const { sign } = await import(hook);
    await sign({
      app,
      identity: "0123456789ABCDEF",
      identityValidation: false,
      platform: "darwin",
      optionsForFile: () => ({ entitlements, hardenedRuntime: true }),
    });
  `;

  it(`signs every Mach-O file and bundle and none of the data among ${FILES} files`, () => {
    const random = seededRandom(SEED);
    const folder = scratchDir("infinitary-release-sign-");
    const bundle = join(folder, "Infinitary.app");
    const contents = join(bundle, "Contents");
    const nested = [
      join(contents, "Frameworks/Electron Framework.framework"),
      join(contents, "Frameworks/Infinitary Helper.app"),
      join(contents, "Frameworks/Infinitary Helper (GPU).app"),
    ];
    const folders = [
      join(contents, "MacOS"),
      join(contents, "Resources"),
      join(contents, "Resources/self-source/docs"),
      join(nested[0] as string, "Versions/A/Libraries"),
      ...nested.slice(1).map((helper) => join(helper, "Contents/MacOS")),
    ];
    for (const path of folders) mkdirSync(path, { recursive: true });
    copyFileSync(join(root, "packaging/release-identity.json"), join(contents, "Info.plist"));

    const expected = [bundle, ...nested];
    for (let i = 0; i < FILES; i++) {
      const isCode = random() < 0.5;
      const bytes = pickFrom(random, isCode ? code : data);
      const name = `${pickFrom(random, stems)}-${i}${pickFrom(random, endings)}`;
      const path = join(pickFrom(random, folders), name);
      if (random() < 0.1) {
        // Bundled git's commands are links; the signer signs through one.
        const target = join(folder, `linked-${i}`);
        writeFileSync(target, bytes);
        symlinkSync(target, path);
      } else writeFileSync(path, bytes);
      if (isCode) expected.push(path);
    }

    const tools = join(folder, "tools");
    mkdirSync(tools);
    symlinkSync(join(root, "tests/fixtures/local-codesign/codesign.sh"), join(tools, "codesign"));
    symlinkSync(join(root, "tests/fixtures/local-codesign/security.sh"), join(tools, "security"));
    const log = join(folder, "codesign.log");
    const verified = join(folder, "verified");
    for (const file of [log, verified]) appendFileSync(file, "");
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        SIGN,
        pathToFileURL(join(root, "scripts/sign-release-mac.mjs")).href,
        bundle,
        join(root, "packaging/entitlements.plist"),
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${tools}${delimiter}${process.env.PATH}`,
          INFINITARY_FAKE_CODESIGN_LOG: log,
          INFINITARY_FAKE_VERIFY_COUNT: verified,
        },
      },
    );
    expect(run.status, run.stderr).toBe(0);

    const signed = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args.includes("--sign"))
      .map((args) => args.at(-1));
    expect(signed.sort()).toEqual(expected.sort());
  }, 10_000);
});
