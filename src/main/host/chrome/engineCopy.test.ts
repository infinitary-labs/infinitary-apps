import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../../tests/helpers/scratchDirs";
import { createEngineCopy } from "./engineCopy";

// The intent: on a Mac, another app's open of Google Chrome reaches the
// person's own Chrome while a task browser runs, so the task browser's runs
// from an app macOS does not take for theirs (docs/task-browser.md, "The
// person's own browser on a Mac"). A Mac-only case in
// chromeEngine.profiles.integration.test.ts clones and starts the real Chrome.

/** Chrome's app as installed, with the version its Info.plist names. */
function installed(version: string): { bundle: string; executable: string } {
  const bundle = join(scratchDir("engine-copy-app-"), "Google Chrome.app");
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  update(bundle, version);
  return {
    bundle,
    executable: join(bundle, "Contents", "MacOS", "Google Chrome"),
  };
}

function update(bundle: string, version: string): void {
  writeFileSync(
    join(bundle, "Contents", "Info.plist"),
    `<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
  );
  writeFileSync(join(bundle, "Contents", "MacOS", "Google Chrome"), `Chrome ${version}`);
}

type Fails = { run?: Error; clone?: Error; check?: Error };

function copier(fails: Fails = {}, folder = data()) {
  /** Each program run or cloned, in order. */
  const steps: string[] = [];
  const profiles: string[] = [];
  const cloned: string[] = [];
  const checked: string[] = [];
  const lines: string[] = [];
  /** Each folder kept out of backups, with how many clones had been made by then. */
  const excluded: [string, number][] = [];
  const copy = createEngineCopy({
    folder,
    env: () => ({}),
    log: (line) => lines.push(line),
    runInstalled: async (executable, profile) => {
      steps.push(`installed ${readFileSync(executable, "utf8")}`);
      profiles.push(profile);
      if (fails.run) throw fails.run;
    },
    clone: async (from, to) => {
      steps.push("clone");
      cloned.push(from);
      await cp(from, to, { recursive: true });
      if (fails.clone) throw fails.clone;
    },
    check: async (executable) => {
      steps.push("copy");
      checked.push(readFileSync(executable, "utf8"));
      if (fails.check) throw fails.check;
    },
    exclude: async (path) => {
      excluded.push([path, cloned.length]);
    },
  });
  /** What a browser starts from once no copy is being made. */
  const made = async (executable: string) => {
    await copy.executableFor(executable);
    await copy.settled();
    return copy.executableFor(executable);
  };
  return {
    copy,
    made,
    folder,
    steps,
    profiles,
    cloned,
    checked,
    lines,
    excluded,
  };
}

const data = () => join(scratchDir("engine-copy-data-"), "task-browser-app");

/** Each app bundle the copies' folder holds, a part of one included. */
function bundles(folder: string): string[] {
  return readdirSync(folder, { recursive: true })
    .map(String)
    .filter((path) => existsSync(join(folder, path, "Contents")));
}

describe("the copy of the installed browser the engine starts from", () => {
  it("starts from the installed browser until a copy has run once, then from the copy", async () => {
    const app = installed("159.0.8154.108");
    const { copy, folder, cloned, checked } = copier();
    const meanwhile = await Promise.all([
      copy.executableFor(app.executable),
      copy.executableFor(app.executable),
    ]);
    expect(meanwhile).toEqual([app.executable, app.executable]);
    await copy.settled();
    const from = await copy.executableFor(app.executable);
    expect(cloned).toEqual([app.bundle]);
    expect(checked).toEqual(["Chrome 159.0.8154.108"]);
    expect(from.startsWith(folder)).toBe(true);
    // macOS takes a folder of the same name for the installed app running.
    expect(from).not.toContain("Google Chrome.app");
    expect(from.endsWith(join("Contents", "MacOS", "Google Chrome"))).toBe(true);
    expect(readFileSync(from, "utf8")).toBe("Chrome 159.0.8154.108");
  });

  // docs/task-browser.md: a backup would keep the whole app again.
  it("keeps the copies' folder out of backups before the first copy is made", async () => {
    const app = installed("159.0.8154.108");
    const { made, folder, excluded } = copier();
    await made(app.executable);
    expect(excluded).toEqual([[folder, 0]]);
  });

  // The reviewer's question, answered by the person: their Chrome runs once,
  // windowless, before each new copy, so that macOS does not take the copy for
  // it (docs/task-browser.md).
  it("runs each installed version once, on a profile of its own, before its copy", async () => {
    const app = installed("159.0.8154.108");
    const first = copier();
    await first.made(app.executable);
    expect(first.steps).toEqual(["installed Chrome 159.0.8154.108", "clone", "copy"]);
    expect(first.profiles[0]?.startsWith(first.folder)).toBe(true);
    const kept = copier({}, first.folder);
    await kept.made(app.executable);
    expect(kept.steps).toEqual(["copy"]);
    update(app.bundle, "160.0.8200.12");
    await kept.made(app.executable);
    expect(kept.steps.slice(1)).toEqual(["installed Chrome 160.0.8200.12", "clone", "copy"]);
  });

  it("keeps the copy for the next run of the app, which runs it once before using it", async () => {
    const app = installed("159.0.8154.108");
    const first = copier();
    const before = await first.made(app.executable);
    const next = copier({}, first.folder);
    expect(await next.copy.executableFor(app.executable)).toBe(app.executable);
    await next.copy.settled();
    expect(await next.copy.executableFor(app.executable)).toBe(before);
    expect(next.cloned).toEqual([]);
    expect(next.checked).toEqual(["Chrome 159.0.8154.108"]);
  });

  it("makes an updated browser a copy of its own, and the next run drops the old one", async () => {
    const app = installed("159.0.8154.108");
    const first = copier();
    const before = await first.made(app.executable);
    update(app.bundle, "160.0.8200.12");
    const after = await first.made(app.executable);
    expect(after).not.toBe(before);
    expect(readFileSync(after, "utf8")).toBe("Chrome 160.0.8200.12");
    // A browser started from the old one still reads its files.
    expect(readFileSync(before, "utf8")).toBe("Chrome 159.0.8154.108");
    const next = copier({}, first.folder);
    expect(await next.made(app.executable)).toBe(after);
    expect(existsSync(before)).toBe(false);
  });

  it.each<[string, Fails]>([
    ["the installed browser does not run", { run: new Error("Headless mode is disabled") }],
    ["no copy can be made", { clone: new Error("No space left on device") }],
    ["the copy does not run", { check: new Error("Operation not permitted") }],
  ])("starts from the installed browser when %s, keeping no part of one", async (_, fails) => {
    const app = installed("159.0.8154.108");
    const { made, folder, lines } = copier(fails);
    expect(await made(app.executable)).toBe(app.executable);
    expect(lines[0]).toContain((fails.run ?? fails.clone ?? fails.check)?.message);
    expect(bundles(folder)).toEqual([]);
  });
});
