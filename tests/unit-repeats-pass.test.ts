import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { directUnitReach, unitFiles } from "../scripts/unit-reach.ts";
import { runKeepingPass, SELECTOR_GATES, selectLocalUnits } from "../scripts/unit-repeats.ts";
import {
  narrowToPass,
  type RecordedPass,
  readPass,
  treeDifference,
  wholeRunFiles,
  writePass,
} from "../scripts/unit-repeats-pass.ts";

/**
 * INF-11899 part d-incremental-repeats: INF-10458's rebuild ran the whole 386-file reader round of
 * `pnpm test:repeats` again after each small fix. A full pass is kept, and a later run runs only what the
 * difference since it reaches, with the same selector (docs/testing.md, "This project's rulings on tests").
 */

// The selector reads the project's import graph: the first read took 13.1 s at its fastest on the Mac mini.
vi.setConfig({ testTimeout: 70_000 });

const ROOT = resolve(import.meta.dirname, "..");
// Each selector read builds the project's import graph, seconds of work, so each difference is read once per file.
const reached = new Map<string, string[]>();
const reach = (paths: readonly string[]) => {
  const key = paths.toSorted().join("\n");
  if (!reached.has(key)) reached.set(key, directUnitReach(paths, unitFiles(ROOT), ROOT));
  return reached.get(key) as string[];
};

const scratches: string[] = [];
afterEach(() => {
  for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratchRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "unit-repeats-pass-"));
  scratches.push(dir);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  return dir;
}

function commitFiles(dir: string, files: Record<string, string>): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  execFileSync("git", ["add", "--all"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "change"], { cwd: dir });
  return execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: dir, encoding: "utf8" }).trim();
}

// A change shaped like a real one: two scripts edited and the test of one of them.
const CHANGE = [
  "scripts/phone-last-pass.ts",
  "scripts/rebase-recheck.ts",
  "tests/rebase-recheck.test.ts",
];
let changeSelection: ReturnType<typeof selectLocalUnits> | undefined;
const selectChange = () => (changeSelection ??= selectLocalUnits(CHANGE, ROOT));

describe("a run after a kept pass", () => {
  it("runs only the readers of the one file that changed since, and keeps the edited test's three rounds", () => {
    const whole = selectChange();
    expect(whole.repeat).toEqual(["tests/rebase-recheck.test.ts"]);
    const narrowed = narrowToPass(whole, whole, ["scripts/phone-last-pass.ts"], reach);
    const readers = reach(["scripts/phone-last-pass.ts"]);
    expect(readers).toContain("tests/phone-since-pass.test.ts");
    expect(narrowed).toEqual({
      kind: "narrowed",
      repeat: [],
      once: readers,
      onMac: [],
      reused: [...whole.repeat, ...whole.once].filter((file) => !readers.includes(file)).toSorted(),
    });
    expect(narrowed.kind === "narrowed" && narrowed.reused).toContain(
      "tests/rebase-recheck.test.ts",
    );
    expect(narrowed.kind === "narrowed" && narrowed.reused).toContain(
      "tests/check-changed-base.test.ts",
    );
  });

  it("gives an edited test three rounds again when its own content changed since", () => {
    const whole = selectChange();
    const narrowed = narrowToPass(whole, whole, ["tests/rebase-recheck.test.ts"], reach);
    expect(narrowed.kind === "narrowed" && narrowed.repeat).toEqual([
      "tests/rebase-recheck.test.ts",
    ]);
    // The selector reads any edited Vitest file into tests/mac-unit-gates.test.ts, and nothing else.
    expect(narrowed.kind === "narrowed" && narrowed.once).toEqual(["tests/mac-unit-gates.test.ts"]);
  });

  it("runs an edited test once when only a file it reads changed, and three times when it was not among the three-round files", () => {
    const whole = selectChange();
    const asReader: Pick<RecordedPass, "repeat" | "once"> = {
      repeat: [],
      once: [...whole.repeat, ...whole.once],
    };
    expect(narrowToPass(whole, asReader, [], reach)).toMatchObject({
      repeat: ["tests/rebase-recheck.test.ts"],
      once: [],
    });
    const fromScript = narrowToPass(whole, whole, ["scripts/rebase-recheck.ts"], reach);
    expect(fromScript.kind === "narrowed" && fromScript.repeat).toEqual([]);
    expect(fromScript.kind === "narrowed" && fromScript.once).toContain(
      "tests/rebase-recheck.test.ts",
    );
  });

  it("runs a file the kept selection did not hold", () => {
    const whole = selectChange();
    const earlier = {
      repeat: whole.repeat,
      once: whole.once.filter((file) => file !== "tests/checks-mode.test.ts"),
    };
    expect(narrowToPass(whole, earlier, [], reach)).toMatchObject({
      repeat: [],
      once: ["tests/checks-mode.test.ts"],
    });
  });

  it("selects the wide set a distant pass's difference reaches", () => {
    const dir = scratchRepo();
    const distant = commitFiles(dir, Object.fromEntries(CHANGE.map((path) => [path, "before\n"])));
    const moved = [
      "scripts/rebase-recheck.ts",
      "scripts/phone-last-pass.ts",
      "scripts/mac-unit-tests.ts",
      "README.md",
    ];
    const now = commitFiles(dir, Object.fromEntries(moved.map((path) => [path, "after\n"])));
    const since = treeDifference(distant, now, dir);
    expect(since?.toSorted()).toEqual(moved.toSorted());
    const whole = selectChange();
    const narrowed = narrowToPass(whole, whole, since ?? [], reach);
    const reached = new Set(reach(moved));
    expect(narrowed.kind === "narrowed" && narrowed.repeat).toEqual([]);
    expect(narrowed.kind === "narrowed" && narrowed.once).toEqual(
      [...whole.repeat, ...whole.once].filter((file) => reached.has(file)).toSorted(),
    );
    expect(narrowed.kind === "narrowed" && narrowed.once.length).toBeGreaterThan(10);
  });

  it("stands for nothing once a file every test run reads changed since", () => {
    const whole = selectChange();
    const named = wholeRunFiles(ROOT);
    expect(named).toEqual(
      expect.arrayContaining(["pnpm-lock.yaml", "tests/helpers/vitestGlobalSetup.ts"]),
    );
    expect(narrowToPass(whole, whole, ["pnpm-lock.yaml"], reach, named)).toEqual({
      kind: "whole",
      reason: "pnpm-lock.yaml changed since, and every test run reads it",
    });
  });

  it("reads no difference from a tree the repository does not hold", () => {
    expect(treeDifference("0".repeat(40), "HEAD^{tree}", scratchRepo())).toBeUndefined();
  });
});

describe("keeping a pass", () => {
  const selection = {
    repeat: ["tests/rebase-recheck.test.ts"],
    once: ["tests/checks-mode.test.ts"],
    onMac: [],
  };
  const pass = (tree: string): RecordedPass => ({
    head: "a".repeat(40),
    tree,
    at: "2026-12-10T12:00:00.000Z",
    repeat: selection.repeat,
    once: selection.once,
  });

  it("keeps a pass only after every round passed, in the working copy's git folder and never as a working-copy file", () => {
    const dir = scratchRepo();
    commitFiles(dir, { "README.md": "readme\n" });
    const status = runKeepingPass(
      selection,
      undefined,
      () => 0,
      () => {},
      () => writePass(pass("first"), dir),
    );
    expect(status).toBe(0);
    expect(readPass(dir)).toEqual(pass("first"));
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).toBe("");
  });

  it.each([
    ["the reader round fails", [1]],
    ["the second edited round fails", [0, 0, 1]],
    ["a round is interrupted", [0, null]],
  ] as [string, (number | null)[]][])("keeps nothing new when %s", (_, statuses) => {
    const dir = scratchRepo();
    writePass(pass("earlier"), dir);
    let round = 0;
    const status = runKeepingPass(
      selection,
      undefined,
      () => statuses[round++] as number | null,
      () => {},
      () => writePass(pass("failed"), dir),
    );
    expect(status).not.toBe(0);
    expect(readPass(dir)).toEqual(pass("earlier"));
  });

  it("keeps nothing for one shard of several", () => {
    const dir = scratchRepo();
    runKeepingPass(
      selection,
      "1/2",
      () => 0,
      () => {},
      () => writePass(pass("shard"), dir),
    );
    expect(readPass(dir)).toBeUndefined();
  });
});

describe("the reader round", () => {
  it("runs the selector's own checks first, in a Vitest run of their own", () => {
    const once = ["src/core/a.test.ts", ...SELECTOR_GATES, "tests/zeta.test.ts"].toSorted();
    const runs: string[][] = [];
    runKeepingPass(
      { repeat: [], once, onMac: [] },
      undefined,
      (args) => {
        runs.push(args.filter((arg) => arg.endsWith(".test.ts")));
        return 0;
      },
      () => {},
      () => {},
    );
    expect(runs).toEqual([
      ["tests/mac-unit-gates.test.ts", "tests/unit-reach.test.ts"],
      ["src/core/a.test.ts", "tests/zeta.test.ts"],
    ]);
  });
});
