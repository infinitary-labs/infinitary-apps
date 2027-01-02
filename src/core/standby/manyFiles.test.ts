import {
  existsSync,
  mkdirSync,
  type PathLike,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { STANDBY_APPLY_ORDER, STANDBY_FULL_ORDER } from "@shared/standby";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { countTurns } from "../../../tests/helpers/countTurns";
import { recordDigest } from "../../../tests/helpers/recordDigest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type Computer,
  closeLater,
  closeOpened,
  computer,
  copyOf,
  type Home,
  home,
  ordersOf,
  stream,
  until,
} from "../../../tests/helpers/standbyHarness";
import { seedTask } from "../tasks/seedTask";

const disk = vi.hoisted(() => ({
  /** While it names an empty folder, every watch watches that one, and names only what a test says (`named`). */
  silent: null as string | null,
  /** Each watch made silent. */
  silenced: [] as { dir: string; heard: (event: string, name: string) => void }[],
  /** While set, hears each path the main thread measures. */
  measured: null as ((path: string) => void) | null,
  /** While set, hears each path whose size and times the main thread reads through any link. */
  sized: null as ((path: string) => void) | null,
  /** While set, the disk's clock ticks this seldom, as FAT's does every two seconds: writes within one tick keep a file's times. */
  tickMs: null as number | null,
}));

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  const watch = ((path: PathLike, ...rest: unknown[]) => {
    if (!disk.silent) return Reflect.apply(actual.watch, actual, [path, ...rest]);
    const heard = rest.at(-1);
    if (typeof heard === "function")
      disk.silenced.push({ dir: String(path), heard: (event, name) => heard(event, name) });
    return actual.watch(disk.silent, { persistent: false });
  }) as typeof actual.watch;
  const lstatSync = ((path: PathLike, ...rest: unknown[]) => {
    disk.measured?.(String(path));
    const facts = Reflect.apply(actual.lstatSync, actual, [path, ...rest]);
    const tick = disk.tickMs;
    if (facts && tick)
      for (const time of ["mtimeMs", "ctimeMs"])
        facts[time] = Math.floor(facts[time] / tick) * tick;
    return facts;
  }) as typeof actual.lstatSync;
  const readStat = ((path: PathLike, ...rest: unknown[]) => {
    disk.sized?.(String(path));
    return Reflect.apply(actual.statSync, actual, [path, ...rest]);
  }) as typeof actual.statSync;
  return { ...actual, watch, lstatSync, statSync: readStat };
});

/** Until the test ends, every watch the stream starts names only what `named` says. */
function unwatched(): void {
  disk.silent = scratchDir("infinitary-standby-unwatched-");
}

/** The silent watch on each file's own root names it, as a real one does for any event of the file, changed or not. */
function named(at: Home, ...paths: string[]): void {
  for (const path of paths) {
    const [root = "", ...inside] = path.split("/");
    for (const each of disk.silenced)
      if (each.dir === join(at.userData, root)) each.heard("change", join(...inside));
  }
}

afterEach(() => {
  closeOpened();
  vi.restoreAllMocks();
  disk.silent = null;
  disk.silenced = [];
  disk.measured = null;
  disk.sized = null;
  disk.tickMs = null;
});

vi.setConfig({ testTimeout: 30_000 });

/**
 * A task that made and deleted whole project trees changed hundreds of
 * thousands of files at once: noting them held the home's main thread for
 * seconds, and every file named again, changed or not, was one more change
 * waiting for each copy.
 */
describe("many files named at once, and named again", () => {
  const KEPT = "crewmates/t1/evidence";

  /** The home's own clock runs ahead, so each file reads as standing unchanged for longer than a tick of the disk's clock. */
  function stoodStill(): void {
    const now = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => now() + 10_000);
  }

  function write(at: Home, path: string, content: string): string {
    const abs = join(at.userData, ...path.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    return path;
  }
  const evidence = (at: Home, count: number) =>
    Array.from({ length: count }, (_, index) =>
      write(at, `${KEPT}/world/${index}.ts`, `export const n = ${index};\n`),
    );
  const held = (there: Computer, path: string) => {
    const abs = join(copyOf(there), ...path.split("/"));
    return existsSync(abs) ? readFileSync(abs, "utf8") : null;
  };
  /** How many changes of the stream the copy was sent. */
  const changesSent = (there: Computer) =>
    ordersOf(there, STANDBY_APPLY_ORDER).reduce(
      (sum, order) => sum + (order.through as number) - (order.from as number),
      0,
    );
  function holdBack(there: Computer): () => void {
    let open = () => {};
    there.gate = new Promise((resolve) => {
      open = resolve;
    });
    return () => {
      there.gate = undefined;
      open();
    };
  }

  it("a file named again and again while a copy waits is one change, and none once named with nothing changed", async () => {
    const at = home();
    const files = evidence(at, 300);
    const first = write(at, `${KEPT}/first.log`, "one\n");
    const one = computer("one");
    unwatched();
    stoodStill();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");

    const release = holdBack(one);
    write(at, first, "one\ntwo\n");
    named(at, first);
    s.flush();
    await until(() => ordersOf(one, STANDBY_APPLY_ORDER).length === 1, "the first change sent");
    for (let round = 0; round < 5; round++) {
      write(at, files[7] as string, `export const n = "round ${round}";\n`);
      named(at, ...files);
      s.flush();
    }
    release();
    await until(
      () => held(one, files[7] as string)?.includes("round 4") ?? false,
      "the last round",
    );
    await until(() => state("one")?.state === "in-sync", "in sync again");
    expect(changesSent(one)).toBe(1 + files.length);

    for (let round = 0; round < 3; round++) {
      named(at, ...files);
      s.flush();
    }
    expect(state("one")?.state).toBe("in-sync");
    write(at, files[9] as string, "export const n = 'changed';\n");
    named(at, ...files);
    s.flush();
    await until(() => held(one, files[9] as string)?.includes("changed") ?? false, "the change");
    await until(() => state("one")?.state === "in-sync", "in sync after the change");
    expect(changesSent(one)).toBe(1 + files.length + 1);
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
  });

  it("a file written anew at its old size and time still reaches the copy, written in place or put in its place", async () => {
    const at = home();
    const path = write(at, `${KEPT}/unpacked.txt`, "first");
    const abs = join(at.userData, ...path.split("/"));
    const then = new Date(1_700_000_000_000);
    utimesSync(abs, then, then);
    const one = computer("one");
    unwatched();
    stoodStill();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    named(at, path);
    s.flush();
    // The copy took that touch before the file is written anew, so only a new one can bring what follows.
    await until(() => changesSent(one) === 1, "the first touch sent");
    await until(() => state("one")?.state === "in-sync", "in sync after the first touch");

    writeFileSync(abs, "again");
    utimesSync(abs, then, then);
    named(at, path);
    s.flush();
    await until(() => held(one, path) === "again", "the file written in place");

    writeFileSync(`${abs}.new`, "third");
    utimesSync(`${abs}.new`, then, then);
    renameSync(`${abs}.new`, abs);
    named(at, path);
    s.flush();
    await until(() => held(one, path) === "third", "the file put in its place");
  });

  it("a file written again within one tick of the disk's clock reaches the copy each time", async () => {
    const at = home();
    const path = write(at, `${KEPT}/count.txt`, "0");
    const one = computer("one");
    unwatched();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    disk.tickMs = 2_000;
    for (let count = 1; count <= 9; count++) {
      write(at, path, `${count}`);
      named(at, path);
      s.flush();
      await until(() => held(one, path) === `${count}`, `write ${count}`);
    }
  });

  it("a task's own database reaches the copy at each write to its log, though its file stands unchanged", async () => {
    const at = home();
    mkdirSync(join(at.userData, ...KEPT.split("/")), { recursive: true });
    const abs = join(at.userData, ...KEPT.split("/"), "notes.db");
    const notes = new Database(abs);
    closeLater({ close: () => notes.close() });
    notes.pragma("journal_mode = WAL");
    notes.exec("CREATE TABLE notes (text TEXT)");
    notes.pragma("wal_checkpoint(TRUNCATE)");
    const one = computer("one");
    unwatched();
    stoodStill();
    const { s, state } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const stands = statSync(abs);
    const kept = () => {
      const copy = new Database(join(copyOf(one), ...KEPT.split("/"), "notes.db"));
      try {
        return copy.prepare("SELECT text FROM notes").pluck().all();
      } finally {
        copy.close();
      }
    };
    const written: string[] = [];
    for (const text of ["first", "second", "third"]) {
      notes.prepare("INSERT INTO notes (text) VALUES (?)").run(text);
      written.push(text);
      named(at, `${KEPT}/notes.db-wal`);
      s.flush();
      await until(() => state("one")?.state === "in-sync", `in sync after ${text}`);
      expect(kept()).toEqual(written);
    }
    expect(statSync(abs)).toMatchObject({ size: stands.size, ctimeMs: stands.ctimeMs });
  });

  it.skipIf(process.platform === "win32")(
    "a link named once is no new change at any look after, nor named again as it stands, and no copy holds it",
    async () => {
      const at = home();
      const target = write(at, `${KEPT}/target.txt`, "the file itself\n");
      const link = `${KEPT}/link.txt`;
      const one = computer("one");
      unwatched();
      const { s, state } = stream(at, [one]);
      s.start();
      s.name("one", true);
      const flushed = async () => {
        s.flush();
        await until(() => state("one")?.state === "in-sync", "in sync");
      };
      await flushed();
      symlinkSync(join(at.userData, ...target.split("/")), join(at.userData, ...link.split("/")));
      named(at, link);
      await flushed();
      expect(changesSent(one)).toBe(1);
      for (let look = 0; look < 3; look++) {
        await s.rescan();
        await flushed();
      }
      expect(changesSent(one)).toBe(1);

      // Once it stood still a while, naming it again is no change either.
      stoodStill();
      for (let round = 0; round < 4; round++) {
        named(at, link);
        await flushed();
      }
      expect(changesSent(one)).toBe(2);
      expect(held(one, link)).toBeNull();
    },
  );

  it("a file changed after one copy took it, and after another's full copy read it, reaches both", async () => {
    const at = home();
    const first = write(at, `${KEPT}/first.log`, "one\n");
    const file = write(at, `${KEPT}/state.json`, "0");
    const one = computer("one");
    const two = computer("two");
    unwatched();
    stoodStill();
    const { s, state } = stream(at, [one, two]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const changed = (path: string, content: string) => {
      write(at, path, content);
      named(at, path);
      s.flush();
    };

    // A change of the file waits for the first copy while the second takes its full copy, which reads the file.
    const releaseOne = holdBack(one);
    changed(first, "one\ntwo\n");
    await until(() => ordersOf(one, STANDBY_APPLY_ORDER).length === 1, "the first change sent");
    changed(file, "1");
    let releaseTwo = () => {};
    two.onOrder = (channel) => {
      if (channel === STANDBY_FULL_ORDER) releaseTwo = holdBack(two);
    };
    s.name("two", true);
    await until(() => ordersOf(two, STANDBY_FULL_ORDER).length === 1, "the full copy read");
    two.onOrder = undefined;
    changed(file, "2");
    releaseTwo();
    await until(() => held(two, file) === "2", "the change after the full copy read the file");

    // The second copy takes a change the first still waits for; the file changes again before the first takes any.
    changed(file, "3");
    await until(() => held(two, file) === "3", "the change on the second copy");
    changed(file, "4");
    await until(() => held(two, file) === "4", "the last change on the second copy");
    releaseOne();
    await until(() => held(one, file) === "4", "the last change on the first copy");
    await until(
      () => state("one")?.state === "in-sync" && state("two")?.state === "in-sync",
      "both in sync",
    );
    const expected = recordDigest(at.userData);
    expect(recordDigest(copyOf(one))).toEqual(expected);
    expect(recordDigest(copyOf(two))).toEqual(expected);
  });

  it("the home's other work has its turn between files, and the wait before an act still ends with every one of them on the copy", async () => {
    const at = home();
    const one = computer("one");
    unwatched();
    // Each turn notes one file.
    const { s, state } = stream(at, [one], { walkSliceMs: 0 });
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const files = evidence(at, 400);
    const turns = countTurns();
    // Each file is measured first as it is noted, and again only as it is sent.
    const notedIn = new Map<string, number>();
    disk.measured = (path) => {
      if (path.includes("world") && !notedIn.has(path)) notedIn.set(path, turns.now());
    };
    named(at, ...files);
    seedTask(at.tasks, { id: "merged", title: "Merged just now", status: "queued" });
    await s.settled();
    turns.stop();
    expect(notedIn.size).toBe(files.length);
    // Two: the stream's own turn and the wait's each note one.
    const inTurn = new Map<number, number>();
    for (const turn of notedIn.values()) inTurn.set(turn, (inTurn.get(turn) ?? 0) + 1);
    expect(Math.max(...inTurn.values())).toBeLessThanOrEqual(2);
    // Read straight after the wait: the copy already holds each file and the change the act follows.
    expect(files.filter((path) => held(one, path) === null)).toEqual([]);
    const copy = new Database(join(copyOf(one), "firstmate.db"), { readonly: true });
    expect(copy.prepare("SELECT title FROM tasks WHERE id = ?").get("merged")).toEqual({
      title: "Merged just now",
    });
    copy.close();
  });

  it("the home's other work has its turn between the files of one order, changed or removed, and before it is made", async () => {
    const at = home();
    const one = computer("one");
    unwatched();
    const { s, state, reach } = stream(at, [one], { walkSliceMs: 0 });
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const files = evidence(at, 400);
    named(at, ...files);
    await s.settled();
    reach(one, false);
    await until(() => state("one")?.state === "away", "away");
    for (const path of files.slice(0, 100)) write(at, path, "export const changed = true;\n");
    for (const path of files.slice(100)) rmSync(join(at.userData, ...path.split("/")));
    named(at, ...files);
    // Out of reach the wait ends once each file is noted, so from here each is measured only as it is sent.
    await s.settled();
    const orders = ordersOf(one, STANDBY_APPLY_ORDER).length;
    const turns = countTurns();
    const readIn: number[] = [];
    disk.measured = (path) => {
      if (path.includes("world")) readIn.push(turns.now());
    };
    let sentIn = 0;
    one.onOrder = (channel) => {
      if (channel === STANDBY_APPLY_ORDER) sentIn = turns.now();
    };
    reach(one, true);
    await until(() => state("one")?.state === "in-sync", "in sync after it came back");
    turns.stop();
    expect(ordersOf(one, STANDBY_APPLY_ORDER)).toHaveLength(orders + 1);
    expect(readIn).toHaveLength(files.length);
    // The order is made in a turn of its own too.
    expect(new Set([...readIn, sentIn]).size).toBe(files.length + 1);
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
  });

  it("the home's other work has its turn between the files of a full copy it need not read again, and hears of its progress only so often", async () => {
    const at = home();
    const one = computer("one");
    unwatched();
    const files = evidence(at, 400);
    const { s, state, reach, told } = stream(at, [one], { walkSliceMs: 0 });
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    // Every file crossed in this copy, and none does in the next.
    expect(told()).toBeLessThan(files.length / 4);
    reach(one, false);
    await until(() => state("one")?.state === "away", "away");
    // The computer no longer knows which change its copy is from, and holds every file of it.
    rmSync(join(one.workDir, "standby", "state.json"));
    const lookedAt: number[] = [];
    disk.sized = (path) => {
      if (path.startsWith(join(at.userData, KEPT))) lookedAt.push(turns.now());
    };
    const turns = countTurns();
    reach(one, true);
    await until(() => state("one")?.state === "in-sync", "the second full copy");
    turns.stop();
    expect(ordersOf(one, STANDBY_FULL_ORDER)).toHaveLength(2);
    expect(lookedAt).toHaveLength(files.length);
    expect(new Set(lookedAt).size).toBe(files.length);
    expect(told()).toBeLessThan(files.length / 4);
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
  });

  it("a copy no longer in sync is told at once, and how much waits together while a burst is noted in many turns, up to its last file", async () => {
    const at = home();
    const one = computer("one");
    unwatched();
    const { s, state, told } = stream(at, [one], { walkSliceMs: 0 });
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const release = holdBack(one);
    const [first = "", ...files] = evidence(at, 401);
    named(at, first);
    s.flush();
    expect(state("one")).toMatchObject({ state: "catching-up", behind: 1 });

    const before = told();
    const measuredAt = new Set<number>();
    disk.measured = (path) => {
      if (path.startsWith(join(at.userData, KEPT))) measuredAt.add(turns.now());
    };
    const turns = countTurns();
    named(at, ...files);
    await until(() => state("one")?.behind === 1 + files.length, "the last file told");
    turns.stop();
    expect(measuredAt.size).toBeGreaterThanOrEqual(files.length);
    expect(told() - before).toBeLessThan(files.length / 4);
    release();
    await until(() => state("one")?.state === "in-sync", "in sync again");
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
  });

  it("a full copy begun while files still wait to be noted ends with every one of them on the copy", async () => {
    const at = home();
    const one = computer("one");
    const two = computer("two");
    unwatched();
    const { s, state } = stream(at, [one, two], { walkSliceMs: 0 });
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    const files = evidence(at, 400);
    named(at, ...files);
    s.name("two", true);
    for (const path of files.slice(0, 100)) rmSync(join(at.userData, ...path.split("/")));
    named(at, ...files.slice(0, 100));
    await until(() => state("two")?.state === "in-sync", "the full copy");
    await s.settled();
    await until(
      () => state("one")?.state === "in-sync" && state("two")?.state === "in-sync",
      "both",
    );
    const expected = recordDigest(at.userData);
    expect(recordDigest(copyOf(one))).toEqual(expected);
    expect(recordDigest(copyOf(two))).toEqual(expected);
  });

  /** Files of one folder as a copy knows them, and what each says once the folder was removed and made again: some new, some as before, one not there again, one more. */
  function world(at: Home) {
    const files = evidence(at, 40);
    return {
      files,
      /** The folder goes and is made again, and the watch names both, before any copy is sent either. */
      removeAndMakeAgain: (s: ReturnType<typeof stream>["s"]) => {
        const folder = `${KEPT}/world`;
        rmSync(join(at.userData, ...folder.split("/")), { recursive: true });
        named(at, ...files, folder);
        s.flush();
        const again = files.slice(1).map((path, index) => {
          const before = `export const n = ${index + 1};\n`;
          return write(at, path, index % 2 ? before : `${before}// again\n`);
        });
        again.push(write(at, `${folder}/more.ts`, "export const more = true;\n"));
        named(at, folder, ...again);
        s.flush();
      },
    };
  }
  const fullCopies = (there: Computer) => ordersOf(there, STANDBY_FULL_ORDER).length;

  it("a folder removed and made again while its files' changes wait for the only copy, away, is whole there once it is back", async () => {
    const at = home();
    const { removeAndMakeAgain } = world(at);
    const one = computer("one");
    unwatched();
    const { s, state, reach } = stream(at, [one]);
    s.start();
    s.name("one", true);
    await until(() => state("one")?.state === "in-sync", "in sync");
    reach(one, false);
    await until(() => state("one")?.state === "away", "away");
    removeAndMakeAgain(s);
    reach(one, true);
    await until(() => state("one")?.state === "in-sync", "in sync after it came back");
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
    expect(fullCopies(one)).toBe(1);
  });

  it("a folder removed and made again while its files' changes wait is whole on the copy in reach and on the one away", async () => {
    const at = home();
    const { removeAndMakeAgain } = world(at);
    const one = computer("one");
    const two = computer("two");
    unwatched();
    const { s, state, reach } = stream(at, [one, two]);
    s.start();
    s.name("one", true);
    s.name("two", true);
    const both = () => state("one")?.state === "in-sync" && state("two")?.state === "in-sync";
    await until(both, "both in sync");
    reach(one, false);
    await until(() => state("one")?.state === "away", "one away");
    for (const round of ["first", "second"]) {
      removeAndMakeAgain(s);
      await until(() => state("two")?.state === "in-sync", `two in sync, ${round} time`);
      expect(recordDigest(copyOf(two))).toEqual(recordDigest(at.userData));
    }
    reach(one, true);
    await until(both, "both in sync after one came back");
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
    expect([fullCopies(one), fullCopies(two)]).toEqual([1, 1]);
  });

  it("a folder removed and made again while a full copy that read it is on its way is whole on the copy", async () => {
    const at = home();
    const { removeAndMakeAgain } = world(at);
    const one = computer("one");
    unwatched();
    const { s, state } = stream(at, [one]);
    s.start();
    let release = () => {};
    one.onOrder = (channel) => {
      if (channel === STANDBY_FULL_ORDER) release = holdBack(one);
    };
    s.name("one", true);
    await until(() => fullCopies(one) === 1, "the full copy read");
    one.onOrder = undefined;
    removeAndMakeAgain(s);
    release();
    await until(() => state("one")?.state === "in-sync", "in sync");
    expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
    expect(fullCopies(one)).toBe(1);
  });

  it.each([
    { holds: "files", failed: false, copies: 1 },
    { holds: "nothing", failed: false, copies: 1 },
    { holds: "nothing", failed: true, copies: 1 },
    // After a failed order the home no longer knows what the copy holds, so the file stays there, the folder's files do not fit, and a full copy brings them.
    { holds: "files", failed: true, copies: 2 },
  ])(
    "a folder with $holds in it that took a file's name while the copy was away reaches it, an order failed before: $failed",
    async ({ holds, failed, copies }) => {
      const at = home();
      const path = write(at, `${KEPT}/notes`, "a file first\n");
      const other = write(at, `${KEPT}/other.txt`, "0");
      const one = computer("one");
      unwatched();
      const { s, state, reach } = stream(at, [one]);
      s.start();
      s.name("one", true);
      await until(() => state("one")?.state === "in-sync", "in sync");
      if (failed) {
        one.failing = true;
        write(at, other, "1");
        named(at, other);
        s.flush();
        await until(() => one.asks.length > 0 && state("one")?.state !== "in-sync", "the failure");
      }
      reach(one, false);
      await until(() => state("one")?.state === "away", "away");
      one.failing = false;
      const abs = join(at.userData, ...path.split("/"));
      rmSync(abs);
      named(at, path);
      s.flush();
      mkdirSync(abs);
      named(at, path);
      if (holds === "files") named(at, write(at, `${path}/page.md`, "a page\n"));
      s.flush();
      reach(one, true);
      await until(() => state("one")?.state === "in-sync", "in sync after it came back");
      expect(recordDigest(copyOf(one))).toEqual(recordDigest(at.userData));
      expect(fullCopies(one)).toBe(copies);
    },
  );
});
