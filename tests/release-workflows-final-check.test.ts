import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { publicationCheckout } from "./helpers/publicationCheckout";
import {
  loadYamlFile,
  root,
  signedChannel,
  type ChannelWorkflow as Workflow,
  workflowString,
  workflowValue,
} from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";

// INF-2267: portable workflow contracts keep the integration cohort and its isolation.
vi.setConfig({ testTimeout: 10_000 });

/**
 * The final check's two machines (INF-17887's plan): the virtual Mac fetches
 * back and gates each place's Mac zip and disk image, and a hosted Linux
 * machine beside it every other copy, each reading its places at once
 * (INF-4347's review: one after another they took 3.3, 3.0, 1.7 and 0.8
 * minutes of each alpha). Alpha run
 * 42565170037 failed its tap check when GitHub, during its own incident,
 * answered six keyless requests for the tap's Ubuntu package 504 in a row,
 * though every copy was right (INF-3224). The step runs here in a scratch
 * checkout, with the workflow's own script and fetcher where the job's
 * tooling checkout keeps them and the real curl, shasum and Linux recipe
 * renderer, against a stand-in release server that holds every place's copies
 * and answers a file the way GitHub did before it serves it. The record is
 * read through a stand-in gh, which fetches from the same server.
 */
describe("the final check's fetch-back", () => {
  const release = loadYamlFile(".github/workflows/release.yml") as Workflow;
  const verify = loadYamlFile(".github/workflows/verify.yml") as Workflow;
  const { jobOf, publishSteps, step } = signedChannel(release, verify);
  // Alpha run 42565170037's names and the places it fetched back from.
  const version = "0.6.5-alpha.378";
  const tag = `v${version}`;
  const zipName = `Infinitary-${version}-universal.zip`;
  const dmgName = `Infinitary-${version}-mac-universal.dmg`;
  const debName = `infinitary-${version}-linux-amd64.deb`;
  const token = "a-token-that-only-reads";
  const places = {
    record: `/record/${tag}`,
    cloudflare: `/releases/v${version}`,
    tap: `/infinitary-labs/homebrew-tap/releases/download/infinitary-alpha-v${version}`,
    "old-tap": `/kunchenguid/homebrew-tap/releases/download/firstmate-3000-alpha-v${version}`,
  } as const;
  type Place = keyof typeof places;
  const every = Object.keys(places) as Place[];
  const machines = {
    mac: { job: "publish", step: "fetch-back" },
    other: { job: "other_copies", step: "other-fetch-back" },
  } as const;
  type Machine = keyof typeof machines;
  // No Mac gate opens the old tap's zip, so the Mac reads nothing there.
  const readBy = { mac: every.filter((place) => place !== "old-tap"), other: every };
  const placeOf = (path: string) => every.find((place) => path.startsWith(`${places[place]}/`));
  const shaOf = (body: Buffer | string) => createHash("sha256").update(body).digest("hex");

  let server: Server;
  let asked: string[];
  // What the server answers a path before it serves the file, in order.
  let answers: Record<string, number[]>;
  // The release's files, set by each run before the step asks for them.
  let files: Record<string, Buffer>;
  // Copies a place serves with other bytes, each with a sidecar that matches them.
  let altered: Record<string, Buffer>;
  // While set, each place's first request waits until every place in it has
  // asked; a place that never asks breaks the wait, and the server then
  // refuses every request, as a check run one place after another would meet.
  let together: { places: Set<Place>; waiting: (() => void)[]; broken: boolean } | null;

  /** A published file, or its checksum sidecar as the upload job writes it. */
  const bodyOf = (path: string) => {
    const name = basename(path);
    const file = name.replace(/\.sha256$/, "");
    const body = altered[path.replace(/\.sha256$/, "")] ?? files[file];
    if (body === undefined || file === name) return body;
    return Buffer.from(`${shaOf(body)}  ${file}\n`);
  };

  beforeEach(async () => {
    asked = [];
    answers = {};
    files = {};
    altered = {};
    together = null;
    server = createServer((request, response) => {
      const path = request.url ?? "";
      asked.push(path);
      const answer = () => {
        const body = bodyOf(path);
        response.statusCode = together?.broken
          ? 404
          : (answers[path]?.shift() ?? (body === undefined ? 404 : 200));
        response.end(response.statusCode === 200 ? body : "");
      };
      const place = placeOf(path);
      if (!together || together.broken || !place || !together.places.delete(place)) return answer();
      together.waiting.push(answer);
      if (together.places.size === 0) for (const waiting of together.waiting.splice(0)) waiting();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  /**
   * One machine's fetch-back step as its job runs it, with the job's and the
   * step's own environment, in a release whose every place is switched on by
   * default: direct downloads and the old-cask switch.
   */
  async function fetchBack(
    machine: Machine,
    pauses: Record<string, string> = {},
    { direct = true, oldCask = true } = {},
  ) {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const folder = scratchDir("infinitary-fetch-back-");
    const { checkout, bin, log, gated } = publicationCheckout(folder);
    const temp = join(folder, "temp");
    mkdirSync(join(temp, "expected"), { recursive: true });
    const packages = join(folder, "packages");
    const linux = join(folder, "linux");
    mkdirSync(packages);
    for (const name of [
      debName,
      `infinitary-${version}-linux-x86_64.rpm`,
      `infinitary-${version}-linux-x86_64.AppImage`,
      `infinitary-${version}-linux-arm64.deb`,
      `infinitary-${version}-linux-aarch64.rpm`,
      `infinitary-${version}-linux-arm64.AppImage`,
    ])
      writeFileSync(join(packages, name), `the package ${name}`);
    const rendered = spawnSync(
      process.execPath,
      [
        join(root, "scripts", "linux-recipes.ts"),
        "release",
        "--version",
        version,
        "--packages",
        packages,
        "--out",
        linux,
      ],
      { encoding: "utf8", env: { ...hostEnv(), RECIPE_HOST: direct ? "downloads" : "tap" } },
    );
    expect(rendered.status, rendered.stderr).toBe(0);
    const linuxNames = readFileSync(join(linux, "assets.txt"), "utf8").trim().split("\n");
    files = {
      [zipName]: Buffer.from("the signed zip"),
      ...(direct ? { [dmgName]: Buffer.from("the disk image") } : {}),
      // INF-5230's piece 1: an alpha's Windows installer, on the record and Cloudflare only.
      [`Infinitary-${version}-windows-x64-setup.exe`]: Buffer.from("the Windows installer"),
      [`Infinitary-${version}-windows-x64.zip`]: Buffer.from("the Windows app zip"),
      ...Object.fromEntries(linuxNames.map((name) => [name, readFileSync(join(linux, name))])),
    };
    // The upload job's list and the Linux names, as the job's earlier step writes them.
    writeFileSync(
      join(temp, "expected", "files.sha256"),
      Object.entries(files)
        .map(([name, body]) => `${shaOf(body)}  ${name}\n`)
        .join(""),
    );
    writeFileSync(
      join(temp, "expected", "linux.txt"),
      linuxNames.map((name) => `${name}\n`).join(""),
    );
    // The record's reader: gh release download, from the stand-in server.
    writeFileSync(
      join(bin, "gh"),
      [
        "#!/bin/bash",
        `echo "gh token=\${GH_TOKEN:+set} $*" >> "${log}"`,
        '[[ "$1 $2" == "release download" ]] || exit 1',
        "TAG=$3; shift 3; PATTERNS=()",
        'while (($#)); do case $1 in --repo) shift 2 ;; --pattern) PATTERNS+=("$2"); shift 2 ;; --dir) DIR=$2; shift 2 ;; *) exit 1 ;; esac; done',
        `for NAME in "\${PATTERNS[@]}"; do curl --silent --fail --output "$DIR/$NAME" "${origin}/record/$TAG/$NAME" || exit 1; done`,
      ].join("\n"),
      { mode: 0o755 },
    );
    const resolve = {
      channel: "alpha",
      dry_run: "false",
      old_cask: String(oldCask),
      version,
      tag_name: tag,
      zip_name: zipName,
      download_base: `${origin}/`,
      download_url: `${origin}${places.tap}/${zipName}`,
      old_download_url: `${origin}${places["old-tap"]}/${zipName}`,
    };
    const contexts = {
      needs: { resolve: { outputs: resolve }, release: { outputs: { direct: String(direct) } } },
      secrets: { GITHUB_TOKEN: token },
    };
    const env = (values: Record<string, string> | undefined) =>
      Object.fromEntries(
        Object.entries(values ?? {}).map(([name, value]) => [
          name,
          workflowString(value, contexts),
        ]),
      );
    const { job, step: id } = machines[machine];
    const found = step(id);
    const outputs = join(temp, "outputs");
    const child = spawn("bash", ["--noprofile", "--norc", "-e", "-c", found.run ?? ""], {
      cwd: checkout,
      env: {
        ...hostEnv(),
        PATH: `${bin}:${hostEnv().PATH}`,
        HOME: folder,
        ...env(jobOf(release, job).env),
        ...env(found.env),
        APP_NAME: "Infinitary.app",
        GITHUB_REPOSITORY: "infinitary-labs/infinitary",
        GITHUB_OUTPUT: outputs,
        RUNNER_TEMP: temp,
        ...pauses,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const status = await new Promise<number | null>((done) => child.on("close", done));
    const outcomes = existsSync(outputs) ? readFileSync(outputs, "utf8").trim().split("\n") : [];
    /** The step before the switches, on the Mac, with the other machine's folder as its artifact carries it. */
    const complete = (other: string) => {
      rmSync(join(temp, "linux-release"), { recursive: true, force: true });
      if (existsSync(other)) cpSync(other, join(temp, "linux-release"), { recursive: true });
      const gate = step("every-copy");
      return spawnSync("bash", ["--noprofile", "--norc", "-e", "-c", gate.run ?? ""], {
        cwd: checkout,
        encoding: "utf8",
        env: {
          PATH: `${bin}:${hostEnv().PATH}`,
          ...env(jobOf(release, "publish").env),
          ...env(gate.env),
          RUNNER_TEMP: temp,
        },
      });
    };
    return {
      status,
      output,
      outcomes,
      gated: gated(),
      linux: join(temp, "linux-release"),
      handed: join(temp, `${machine}-copies`),
      complete,
    };
  }

  /** The files a place holds: the disk image, Windows installer and Windows zip only on the record and Cloudflare. */
  const windowsZipName = `Infinitary-${version}-windows-x64.zip`;
  const heldBy = (place: Place) =>
    Object.keys(files).filter(
      (name) =>
        place === "record" ||
        place === "cloudflare" ||
        (name !== dmgName && name !== windowsZipName && !name.endsWith(".exe")),
    );
  const onMac = [zipName, dmgName];
  const checkedBy = (machine: Machine, place: Place) =>
    heldBy(place).filter(
      (name) => (machine === "mac") === (place !== "old-tap" && onMac.includes(name)),
    );

  /** Each Mac gate that ran, with the folder it read, whatever order the places ran in. */
  const gatesRun = (gated: string[]) =>
    gated
      .filter((line) => !line.startsWith("gh "))
      .map((line) => {
        const [gate, , target] = line.split(" ");
        return `${gate} ${basename(dirname(target ?? ""))}`;
      })
      .sort();
  const everyGate = [
    "check-app-launch.sh homebrew-extract",
    "check-app-launch.sh public-extract",
    "check-app-launch.sh recorded-extract",
    "verify-app.sh homebrew-extract",
    "verify-app.sh public-extract",
    "verify-app.sh recorded-extract",
    "verify-mac-dmg.sh public-verify",
    "verify-mac-dmg.sh recorded-verify",
  ];

  it.each(["mac", "other"] as const)(
    "the %s machine reads its places at once, checks each of its copies, and hands the token only to the record's reader",
    async (machine) => {
      const read = readBy[machine];
      // Each place's first request waits for every other place's.
      together = { places: new Set(read), waiting: [], broken: false };
      const breaker = setTimeout(() => {
        if (!together || together.places.size === 0) return;
        together.broken = true;
        for (const waiting of together.waiting.splice(0)) waiting();
      }, 8_000);
      // A refusal is not tried again after a pause, so a broken wait fails at once.
      const { status, output, outcomes, gated, linux, handed } = await fetchBack(machine, {
        FETCH_REFUSAL_PAUSE_SECONDS: "0",
      });
      clearTimeout(breaker);
      expect(status, output).toBe(0);
      expect(together.broken, "a place asked only after another place's check ended").toBe(false);
      expect(outcomes).toEqual(read.map((place) => `${place}=passed`));
      // Exactly this machine's copies and their sidecars: no tap carries the
      // disk image or a Windows file, so neither tap is asked for one.
      expect(asked.toSorted()).toEqual(
        read
          .flatMap((place) =>
            checkedBy(machine, place).flatMap((name) => [
              `${places[place]}/${name}`,
              `${places[place]}/${name}.sha256`,
            ]),
          )
          .toSorted(),
      );
      // The Mac gates ran on what came back from each place but Firstmate 3000's, and only on the Mac.
      expect(gatesRun(gated)).toEqual(machine === "mac" ? everyGate : []);
      for (const line of gated.filter((each) => each.split(" ")[0]?.endsWith(".sh")))
        expect(line, "a check other than the record's reader held the token").toMatch(
          /^\S+ token= /,
        );
      const reads = gated.filter((line) => line.startsWith("gh "));
      expect(reads).toHaveLength(checkedBy(machine, "record").length);
      for (const line of reads) expect(line).toMatch(/^gh token=set release download /);
      if (machine === "mac") return;
      // The Linux release the tap writer and the feeds read is laid out from the record's copies.
      for (const name of readFileSync(join(linux, "assets.txt"), "utf8").trim().split("\n"))
        expect(shaOf(readFileSync(join(linux, name))), name).toBe(shaOf(files[name] ?? ""));
      expect(readdirSync(handed).toSorted()).toEqual([
        "SHA256SUMS",
        "checked.txt",
        "manifest.json",
      ]);
      expect(readFileSync(join(handed, "manifest.json"), "utf8")).toBe(
        readFileSync(join(linux, "manifest.json"), "utf8"),
      );
    },
    20_000,
  );

  it.each(["cloudflare", "tap", "old-tap"] as const)(
    "%s waits out the release server's 504s while every place is still checked",
    async (place) => {
      // GitHub's reading in run 42565170037: the Ubuntu package's first try
      // and its five retries all answered 504.
      const deb = `${places[place]}/${debName}`;
      answers[deb] = [504, 504, 504, 504, 504, 504];
      const { status, output, outcomes } = await fetchBack("other", { FETCH_PAUSE_SECONDS: "0" });
      expect(status, output).toBe(0);
      expect(asked.filter((path) => path === deb)).toHaveLength(7);
      expect(output.match(/gave HTTP 504 after \d+s; the host is not answering/g)).toHaveLength(6);
      expect(outcomes).toEqual(every.map((each) => `${each}=passed`));
      for (const each of every)
        for (const name of checkedBy("other", each))
          expect(asked).toContain(`${places[each]}/${name}`);
    },
  );

  it.each([
    ["mac", zipName],
    ["other", debName],
  ] as const)(
    "the %s machine fails naming the place whose copy is refused, or whose host is still not answering once its patience is spent",
    async (machine, name) => {
      // A 404 is the answer a private or missing asset gets: no patience covers it.
      const copy = `${places.tap}/${name}`;
      const gates = machine === "mac" ? everyGate.filter((gate) => !gate.includes("homebrew")) : [];
      answers[copy] = [404, 404, 404, 404, 404, 404, 404];
      const refused = await fetchBack(machine, {
        FETCH_PATIENCE_SECONDS: "3600",
        FETCH_PAUSE_SECONDS: "0",
        FETCH_REFUSAL_PAUSE_SECONDS: "0",
      });
      expect(refused.status).not.toBe(0);
      expect(refused.output).toContain(`${copy} answered HTTP 404 on six tries`);
      expect(refused.output).toContain("fetch-back-copies: tap failed; nothing moves");
      expect(asked.filter((path) => path === copy)).toHaveLength(6);
      // The other places were still read and checked; the tap's app was not gated.
      expect(refused.outcomes).toEqual(
        readBy[machine].map((place) => `${place}=${place === "tap" ? "failed" : "passed"}`),
      );
      expect(gatesRun(refused.gated)).toEqual(gates);
      expect(existsSync(join(refused.handed, "checked.txt"))).toBe(false);

      asked = [];
      answers = { [copy]: [504, 504] };
      const unanswered = await fetchBack(machine, {
        FETCH_PATIENCE_SECONDS: "0",
        FETCH_PAUSE_SECONDS: "0",
      });
      expect(unanswered.status).not.toBe(0);
      expect(unanswered.output).toMatch(
        /still gave HTTP 504 after \d+s of waiting; the host is not answering, so the file is unchecked/,
      );
      expect(asked.filter((path) => path === copy)).toHaveLength(1);
      expect(unanswered.outcomes).toContain("tap=failed");
      expect(gatesRun(unanswered.gated)).toEqual(gates);
    },
  );

  /**
   * The switches the publication job reaches, as Actions runs its steps from
   * its own fetch-back on: a step runs once every step before it passed. The
   * hosted check's folder arrives only when that check passed, as its last
   * step alone keeps it and scripts/release-zip.mjs finds it.
   */
  async function switched(places: { direct?: boolean; oldCask?: boolean } = {}) {
    const mac = await fetchBack("mac", {}, places);
    const other = await fetchBack("other", {}, places);
    const contexts = {
      needs: {
        resolve: {
          outputs: { dry_run: "false", old_cask: String(places.oldCask ?? true) },
        },
        release: { outputs: { direct: String(places.direct ?? true) } },
      },
    };
    const reached: string[] = [];
    let complete: ReturnType<typeof mac.complete> | undefined;
    const from = publishSteps.indexOf(step("fetch-back"));
    for (const each of publishSteps.slice(from, publishSteps.indexOf(step("feeds")) + 1)) {
      expect((each as Record<string, unknown>)["continue-on-error"], each.name).toBeUndefined();
      expect(each.if, each.name).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/);
      if (workflowValue(each.if ?? "true", contexts) !== true) continue;
      if (each.id === "fetch-back" && mac.status !== 0) break;
      if (each.id === "other-copies" && other.status !== 0) break;
      if (each.id === "every-copy") {
        complete = mac.complete(other.handed);
        if (complete.status !== 0) break;
      }
      if (each.id && ["tap", "old-tap", "feeds"].includes(each.id)) reached.push(each.id);
    }
    return { mac, other, complete, reached };
  }

  // INF-17887's plan: "one wrong byte in a non-Mac copy stops the switch".
  it.each([
    ["record", `infinitary-${version}-linux-x86_64.rpm`],
    ["cloudflare", `Infinitary-${version}-windows-x64.zip`],
    ["tap", `infinitary-${version}-linux-arm64.deb`],
    ["old-tap", zipName],
  ] as const)(
    "one wrong byte in %s's %s stops every switch, though its sidecar matches it",
    async (place, name) => {
      const right = await switched();
      expect(right.reached, right.other.output).toEqual(["tap", "old-tap", "feeds"]);
      const wrong = Buffer.from(files[name] ?? "");
      wrong[0] = (wrong[0] ?? 0) ^ 1;
      altered = { [`${places[place]}/${name}`]: wrong };
      const { mac, other, reached } = await switched();
      expect(mac.status, mac.output).toBe(0);
      expect(other.status).not.toBe(0);
      expect(other.output).toContain(`${name} is not the file the upload job uploaded`);
      expect(other.output).toContain(`fetch-back-copies: ${place} failed; nothing moves`);
      expect(reached).toEqual([]);
    },
    40_000,
  );

  // INF-17887's plan: "Keep: every place's every file fetched back".
  // Formal verification, a bounded check: every set of places a release can
  // publish to, with every copy in turn missing from the two machines' lists.
  it("checks every copy on every place once between the two machines, and switches nothing with any one unchecked", async () => {
    for (const direct of [true, false])
      for (const oldCask of [true, false]) {
        const { mac, other, complete, reached } = await switched({ direct, oldCask });
        const label = `direct ${direct}, old cask ${oldCask}: ${complete?.stderr}`;
        expect(reached, label).toEqual([
          "tap",
          ...(oldCask ? ["old-tap"] : []),
          ...(direct ? ["feeds"] : []),
        ]);
        const published = every.filter(
          (place) => (place !== "cloudflare" || direct) && (place !== "old-tap" || oldCask),
        );
        const lists = { mac, other };
        const lines = (["mac", "other"] as const).flatMap((machine) =>
          readFileSync(join(lists[machine].handed, "checked.txt"), "utf8")
            .trim()
            .split("\n")
            .map((line) => ({ machine, line })),
        );
        expect(lines.map(({ line }) => line).toSorted(), label).toEqual(
          published
            .flatMap((place) =>
              heldBy(place).map(
                (name) => `${place} ${shaOf(files[name] ?? "")} ${files[name]?.length} ${name}`,
              ),
            )
            .toSorted(),
        );
        for (const { machine, line } of lines) {
          const list = join(lists[machine].handed, "checked.txt");
          const whole = readFileSync(list, "utf8");
          writeFileSync(list, whole.replace(`${line}\n`, ""));
          const refused = mac.complete(other.handed);
          expect(refused.status, `${label} without ${line}`).toBe(1);
          const [place, sha256, , name] = line.split(" ");
          expect(refused.stderr).toContain(`${place} ${sha256} ${name}`);
          writeFileSync(list, whole);
        }
      }
  }, 120_000);
});
