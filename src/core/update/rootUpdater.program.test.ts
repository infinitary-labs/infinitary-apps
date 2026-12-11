import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderUpdater } from "../../../packaging/linux/render-updater.mjs";
import { PACKAGE_ENDINGS } from "../../../scripts/linux-recipes";
import { waitCap } from "../../../tests/helpers/budgets";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { rootInstallScript } from "./rootInstall";

// INF-12012 (INF-12006's approved allowed-once route, part C): the program a
// person lets run as root with no password trusts nothing their account can
// choose (docs/linux-packages.md, "Updates with no password"). Two rules,
// checked on the program as the package renders it, through
// tests/fixtures/updater-harness.py, which stands in only its network, root
// install, chip and kind file:
//
// 1. It installs only the version it was given, newer than the installed
//    one, and only a package the release source published for it: the
//    builds file's entry when its channel names that version as newest, from
//    that release's own folder, or else that version's own release file, and
//    only bytes matching the SHA-256 published for it.
// 2. No argument or environment value changes where it downloads from.

// Integration budget (docs/test-cohorts.md): each describe runs the program in Python.
const BUDGET_MS = 10_000;
vi.setConfig({ testTimeout: BUDGET_MS });

const ROOT = join(__dirname, "../../..");
const BASE: string = JSON.parse(
  readFileSync(join(ROOT, "packaging/release-source.json"), "utf8"),
).downloadBase;
const BUILDS_URL = `${BASE}feeds/infinitary-builds.json`;

/** The program as the package build renders it, for one installed version. */
function rendered(version: string): string {
  const path = join(scratchDir("inf-updater-program-"), "infinitary-update");
  writeFileSync(
    path,
    renderUpdater(readFileSync(join(ROOT, "packaging/linux/updater/infinitary-update"), "utf8"), {
      version,
      downloadBase: BASE,
      installScript: rootInstallScript({ work: false }),
    }),
  );
  return path;
}

type Case = {
  argv: string[];
  env: Record<string, string>;
  machine: string;
  kind: "deb" | "rpm";
  builds: string | null;
  served: string;
  /** Text served at each `.sha256` address; any other answers 404. */
  sidecars?: Record<string, string>;
};
type Answer = {
  code: number;
  out: string;
  opened: string[];
  proxies: Record<string, string>[];
  installs: { sha256: string; said: string; kind: string }[];
};

// spawnSync holds the event loop, so the test's own limit cannot end a
// harness that hangs: the spawn carries the wall cap a test's budget gets
// (docs/test-cohorts.md, "Budgets").
const HARNESS_MS = waitCap(BUDGET_MS);

function runCases(program: string, cases: Case[]): Answer[] {
  const ran = spawnSync(
    "python3",
    ["-I", "-B", join(ROOT, "tests/fixtures/updater-harness.py"), program, scratchDir("inf-up-")],
    {
      input: JSON.stringify(cases),
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      timeout: HARNESS_MS,
      killSignal: "SIGKILL",
    },
  );
  if (ran.error) throw new Error(`the harness did not finish: ${ran.error.message}`);
  if (ran.status !== 0)
    throw new Error(`the harness stopped (${ran.signal ?? ran.status}): ${ran.stderr}`);
  return JSON.parse(ran.stdout);
}

const hex = (text: string) => Buffer.from(text).toString("hex");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const PACKAGE = "the published package's bytes";
const TAMPERED = "some other package's bytes";

/** A builds file publishing `version` on `channel` for one chip and kind. */
function buildsFile(
  channel: string,
  version: string,
  chip: string,
  kind: string,
  download: { url: string; sha256: string },
): string {
  return JSON.stringify({
    schemaVersion: 1,
    channels: { [channel]: { version, systems: { linux: { [chip]: { [kind]: download } } } } },
  });
}

/**
 * Published versions with their relation to each installed version, typed
 * from the version order docs/alpha.md gives (X.Y.Z-alpha.N comes before
 * X.Y.Z; numbers compare as numbers), never worked out by the program.
 * `stable` says whether the stable channel carries it; `null` names one no
 * channel carries.
 */
const INSTALLED = ["0.8.20", "0.8.20-alpha.3"] as const;
/** A version both channels carry and newer than both installed ones, other than `version`. */
const otherThan = (version: string) => (version === "0.9.0" ? "0.8.21" : "0.9.0");
const PUBLISHED: { version: string; stable: boolean | null; newer: [boolean, boolean] }[] = [
  { version: "0.8.19", stable: true, newer: [false, false] },
  { version: "0.8.20", stable: true, newer: [false, true] },
  { version: "0.8.21", stable: true, newer: [true, true] },
  { version: "0.9.0", stable: true, newer: [true, true] },
  { version: "1.0.0", stable: true, newer: [true, true] },
  { version: "0.8.100", stable: true, newer: [true, true] },
  { version: "0.8.3", stable: true, newer: [false, false] },
  { version: "0.8.20-alpha.2", stable: false, newer: [false, false] },
  { version: "0.8.20-alpha.3", stable: false, newer: [false, false] },
  { version: "0.8.20-alpha.4", stable: false, newer: [false, true] },
  { version: "0.8.20-alpha.10", stable: false, newer: [false, true] },
  { version: "0.8.21-alpha.0", stable: false, newer: [true, true] },
  { version: "0.8.10-alpha.30", stable: false, newer: [false, false] },
  { version: "0.8.20.1", stable: null, newer: [false, false] },
  { version: "v0.8.21", stable: null, newer: [false, false] },
  { version: "0.8.021", stable: null, newer: [false, false] },
  { version: "0.8.21-beta.1", stable: null, newer: [false, false] },
  { version: "0.8.21-alpha.01", stable: null, newer: [false, false] },
];

/** Where a build's download may say it is; only `own` is that release's own folder. */
const ADDRESSES: { name: string; url: (version: string, kind: string) => string }[] = [
  { name: "own", url: (v, k) => `${BASE}releases/v${v}/infinitary_${v}_amd64.${k}` },
  { name: "another release", url: (v, k) => `${BASE}releases/v0.0.1/infinitary_${v}.${k}` },
  { name: "another host", url: (v, k) => `https://elsewhere.invalid/releases/v${v}/i.${k}` },
  {
    name: "plain http",
    url: (v, k) => `${BASE.replace("https://", "http://")}releases/v${v}/i.${k}`,
  },
  { name: "climbs out", url: (v, k) => `${BASE}releases/v${v}/../v0.0.1/i.${k}` },
  { name: "another kind", url: (v, k) => `${BASE}releases/v${v}/i.${k === "deb" ? "rpm" : "deb"}` },
  { name: "with a query", url: (v, k) => `${BASE}releases/v${v}/i.${k}?from=x` },
  { name: "a folder below", url: (v, k) => `${BASE}releases/v${v}/more/i.${k}` },
];

/** The SHA-256 a build names; only `published` is the published bytes' own. */
const CHECKSUMS: { name: string; sha256: string }[] = [
  { name: "published", sha256: sha(PACKAGE) },
  { name: "another file's", sha256: sha(TAMPERED) },
  { name: "upper case", sha256: sha(PACKAGE).toUpperCase() },
  { name: "cut short", sha256: sha(PACKAGE).slice(0, 63) },
];

describe("the package's own updater, as the package renders it", () => {
  // Bounded check: every installed version × published version × channel ×
  // version given × address × checksum × served bytes below, on a deb,
  // 18,432 cases. No release file is published beside them, so a version the
  // channel does not name as newest has nothing else to install from.
  it("installs the version given as its channel's newest only when newer than its own, from that release, matching its SHA-256", () => {
    let installed = 0;
    for (const [at, own] of INSTALLED.entries()) {
      const program = rendered(own);
      const cases: Case[] = [];
      const expected: (string | null)[] = [];
      const bytes: string[] = [];
      for (const published of PUBLISHED)
        for (const channel of ["stable", "alpha"] as const)
          for (const given of [published.version, otherThan(published.version)])
            for (const address of ADDRESSES)
              for (const checksum of CHECKSUMS)
                for (const served of [PACKAGE, TAMPERED]) {
                  const kind = "deb";
                  cases.push({
                    argv: ["infinitary-update", channel, given],
                    env: {},
                    machine: "x86_64",
                    kind,
                    builds: buildsFile(channel, published.version, "x64", kind, {
                      url: address.url(published.version, kind),
                      sha256: checksum.sha256,
                    }),
                    served: hex(served),
                  });
                  const carried =
                    published.stable === true ||
                    (published.stable === false && channel === "alpha");
                  // The bytes served match the SHA-256 the builds file names.
                  const matches =
                    (checksum.name === "published" && served === PACKAGE) ||
                    (checksum.name === "another file's" && served === TAMPERED);
                  const installs =
                    given === published.version &&
                    carried &&
                    published.newer[at] &&
                    address.name === "own" &&
                    matches;
                  expected.push(installs ? published.version : null);
                  bytes.push(served);
                }
      const answers = runCases(program, cases);
      for (const [index, answer] of answers.entries()) {
        const version = expected[index];
        const described = { own, case: cases[index], answer };
        if (version === null) {
          expect(answer.installs, JSON.stringify(described)).toEqual([]);
          expect(answer.code, JSON.stringify(described)).not.toBe(0);
        } else {
          installed++;
          const served = sha(bytes[index] as string);
          expect(answer.installs, JSON.stringify(described)).toEqual([
            { sha256: served, said: served, kind: "deb" },
          ]);
          expect(answer.out).toContain(`infinitary:installed=${version}\n`);
          expect(answer.code).toBe(0);
        }
      }
    }
    // Counted from PUBLISHED, each with its two matching checksums: from 0.8.20,
    // stable takes 4 and alpha 5; from 0.8.20-alpha.3, stable takes 5 and alpha 8.
    expect(installed).toBe(2 * (4 + 5) + 2 * (5 + 8));
  });

  // Bounded check: every installed version × version given × channel ×
  // checksum file × served bytes below, on a deb whose channel's newest is
  // another version, 1,440 cases.
  it("installs a version its channel no longer names as newest only when newer than its own, from its own release file, matching the SHA-256 published beside it", () => {
    const newest = "2.0.0";
    const file = (version: string) => `infinitary-${version}-linux${PACKAGE_ENDINGS.x64.deb}`;
    const release = (version: string) => `${BASE}releases/v${version}/${file(version)}`;
    const SIDECARS: { name: string; text: ((version: string) => string) | null }[] = [
      { name: "none", text: null },
      { name: "published", text: (v) => `${sha(PACKAGE)}  ${file(v)}\n` },
      { name: "another file's", text: (v) => `${sha(TAMPERED)}  ${file(v)}\n` },
      { name: "names another file", text: () => `${sha(PACKAGE)}  infinitary.deb\n` },
      { name: "upper case", text: (v) => `${sha(PACKAGE).toUpperCase()}  ${file(v)}\n` },
    ];
    let installed = 0;
    for (const [at, own] of INSTALLED.entries()) {
      const program = rendered(own);
      const cases: Case[] = [];
      const expected: (string | null)[] = [];
      for (const published of PUBLISHED)
        for (const channel of ["stable", "alpha"] as const)
          for (const sidecar of SIDECARS)
            for (const served of [PACKAGE, TAMPERED]) {
              const given = published.version;
              cases.push({
                argv: ["infinitary-update", channel, given],
                env: {},
                machine: "x86_64",
                kind: "deb",
                builds: buildsFile(channel, newest, "x64", "deb", {
                  url: release(newest),
                  sha256: sha(PACKAGE),
                }),
                served: hex(served),
                ...(sidecar.text
                  ? { sidecars: { [`${release(given)}.sha256`]: sidecar.text(given) } }
                  : {}),
              });
              const carried =
                published.stable === true || (published.stable === false && channel === "alpha");
              const matches =
                (sidecar.name === "published" && served === PACKAGE) ||
                (sidecar.name === "another file's" && served === TAMPERED);
              expected.push(carried && published.newer[at] && matches ? given : null);
            }
      const answers = runCases(program, cases);
      for (const [index, answer] of answers.entries()) {
        const version = expected[index];
        const described = JSON.stringify({ own, case: cases[index], answer });
        if (version === null) {
          expect(answer.installs, described).toEqual([]);
          expect(answer.code, described).not.toBe(0);
        } else {
          installed++;
          expect(answer.opened, described).toEqual([
            BUILDS_URL,
            `${release(version)}.sha256`,
            release(version),
          ]);
          expect(answer.installs, described).toHaveLength(1);
          expect(answer.out, described).toContain(`infinitary:installed=${version}\n`);
          expect(answer.code, described).toBe(0);
        }
      }
    }
    // The same versions as the newest-route check above, each with its two matching checksum files.
    expect(installed).toBe(2 * (4 + 5) + 2 * (5 + 8));
  });

  it("names a version's own release file by this computer's chip and this package's kind", () => {
    const program = rendered("0.8.20");
    const cases: Case[] = [];
    const files: string[] = [];
    for (const [machine, chip] of [
      ["x86_64", "x64"],
      ["aarch64", "arm64"],
    ] as const)
      for (const kind of ["deb", "rpm"] as const) {
        const url = `${BASE}releases/v0.8.21/infinitary-0.8.21-linux${PACKAGE_ENDINGS[chip][kind]}`;
        files.push(url);
        cases.push({
          argv: ["infinitary-update", "stable", "0.8.21"],
          env: {},
          machine,
          kind,
          builds: buildsFile("stable", "0.9.0", chip, kind, {
            url: `${BASE}releases/v0.9.0/infinitary-0.9.0-linux${PACKAGE_ENDINGS[chip][kind]}`,
            sha256: sha(PACKAGE),
          }),
          served: hex(PACKAGE),
          sidecars: { [`${url}.sha256`]: `${sha(PACKAGE)}  ${url.split("/").pop()}\n` },
        });
      }
    const answers = runCases(program, cases);
    expect(answers.map((answer) => answer.opened.at(-1))).toEqual(files);
    expect(answers.map((answer) => answer.installs.map((install) => install.kind))).toEqual([
      ["deb"],
      ["rpm"],
      ["deb"],
      ["rpm"],
    ]);
  });

  it("installs only the build published for this computer's chip and this package's kind", () => {
    const program = rendered("0.8.20");
    const offer = (
      chip: string,
      machine: string,
      kind: "deb" | "rpm",
      own: "deb" | "rpm",
    ): Case => ({
      argv: ["infinitary-update", "stable", "0.8.21"],
      env: {},
      machine,
      kind: own,
      builds: buildsFile("stable", "0.8.21", chip, kind, {
        url: `${BASE}releases/v0.8.21/infinitary-0.8.21.${kind}`,
        sha256: sha(PACKAGE),
      }),
      served: hex(PACKAGE),
    });
    const answers = runCases(program, [
      offer("x64", "x86_64", "deb", "deb"),
      offer("x64", "x86_64", "rpm", "rpm"),
      offer("arm64", "aarch64", "rpm", "rpm"),
      offer("arm64", "x86_64", "deb", "deb"),
      offer("x64", "aarch64", "deb", "deb"),
      offer("x64", "riscv64", "deb", "deb"),
      offer("x64", "x86_64", "deb", "rpm"),
      offer("x64", "x86_64", "rpm", "deb"),
    ]);
    expect(answers.map((answer) => answer.installs.map((install) => install.kind))).toEqual([
      ["deb"],
      ["rpm"],
      ["rpm"],
      [],
      [],
      [],
      [],
      [],
    ]);
  });
});

/** A small seeded generator (mulberry32), so every run tries the same cases. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;
  return { next, pick };
}

/** Words an account could pass, and names and values it could set, aimed at another source. */
const ELSEWHERE = [
  "https://elsewhere.invalid/",
  "https://elsewhere.invalid/feeds/infinitary-builds.json",
  "http://127.0.0.1:8080",
  "file:///tmp/infinitary.deb",
];
const CHANNELS = ["stable", "alpha"] as const;
const FLAGS = ["--base", "--source", "--url", "-b"];
const WORDS = [
  "stable",
  "alpha",
  "beta",
  "Stable",
  "--base",
  "--source",
  "",
  "stable ",
  "check",
  "0.8.21",
  "0.8.21 ",
  ...ELSEWHERE,
];
const NAMES = [
  "http_proxy",
  "https_proxy",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DOWNLOAD_BASE",
  "INFINITARY_DOWNLOAD_BASE",
  "INFINITARY_UPDATE_BASE",
  "INFINITARY_BUILDS_URL",
  "BUILDS_URL",
  "HOME",
  "PATH",
  "TMPDIR",
];
const VALUES = [...ELSEWHERE, "/tmp/elsewhere", "1", ""];

describe("where the package's own updater downloads from", () => {
  // Property test: no proof tool reads the program's Python, and the
  // arguments and environment have no small bound; 1,000 seeded cases.
  it("is the release source's builds file and that release's own folder, whatever the arguments and environment", () => {
    const program = rendered("0.8.20");
    const download = `${BASE}releases/v0.8.21/infinitary_0.8.21_amd64.deb`;
    const builds = JSON.stringify({
      schemaVersion: 1,
      channels: Object.fromEntries(
        ["stable", "alpha"].map((channel) => [
          channel,
          {
            version: "0.8.21",
            systems: { linux: { x64: { deb: { url: download, sha256: sha(PACKAGE) } } } },
          },
        ]),
      ),
    });
    const random = generator(12012);
    const cases: Case[] = [];
    for (let index = 0; index < 1000; index++) {
      const argv = ["infinitary-update"];
      // Over half pass one allowed channel and its newest version, so the
      // environment meets a run that downloads; a quarter follow them with a
      // flag naming another source; the rest are any words.
      const shape = random.next();
      if (shape < 0.55) argv.push(random.pick(CHANNELS), "0.8.21");
      else if (shape < 0.8)
        argv.push(random.pick(CHANNELS), "0.8.21", random.pick(FLAGS), random.pick(ELSEWHERE));
      else
        for (let count = Math.floor(random.next() * 4); count > 0; count--)
          argv.push(random.pick(WORDS));
      const env: Record<string, string> = {};
      for (let count = 1 + Math.floor(random.next() * 6); count > 0; count--)
        env[random.pick(NAMES)] = random.pick(VALUES);
      cases.push({ argv, env, machine: "x86_64", kind: "deb", builds, served: hex(PACKAGE) });
    }
    const answers = runCases(program, cases);
    let downloaded = 0;
    for (const [index, answer] of answers.entries()) {
      const { argv, env } = cases[index] as Case;
      const described = JSON.stringify({ argv, env, answer });
      if (argv.length === 2 && argv[1] === "check") {
        expect(answer.code, described).toBe(0);
        expect(answer.opened, described).toEqual([]);
        continue;
      }
      const installs =
        argv.length === 3 && (argv[1] === "stable" || argv[1] === "alpha") && argv[2] === "0.8.21";
      if (!installs) {
        expect(answer.code, described).toBe(2);
        expect(answer.opened, described).toEqual([]);
        continue;
      }
      downloaded++;
      expect(answer.opened, described).toEqual([BUILDS_URL, download]);
      // Every connection it made named no proxy, whatever the environment named.
      expect(answer.proxies, described).toEqual([{}, {}]);
      expect(answer.installs, described).toEqual([
        { sha256: sha(PACKAGE), said: sha(PACKAGE), kind: "deb" },
      ]);
    }
    expect(downloaded).toBeGreaterThan(500);
  });
});
