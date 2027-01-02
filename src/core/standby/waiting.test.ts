import { describe, expect, it } from "vitest";
import { type WaitingChange, WaitingChanges } from "./waiting";

/**
 * The changes waiting for a copy (docs/devices.md, "One numbered stream"). A
 * task that made and deleted whole project trees filled the list with
 * hundreds of thousands of files, and letting go of the 2,000 a copy had
 * just taken went over the whole list for each one, which held the home's
 * main thread for seconds a batch.
 */

/** The list as it reads: every answer goes over all of it. */
class PlainList {
  changes: WaitingChange[] = [];
  given = 0;
  removed: string[] = [];
  carries = (path: string) =>
    this.changes.some(
      (each) => each.kind === "touch" && each.path === path && each.seq > this.given,
    );
  bytes = () => this.changes.reduce((sum, each) => sum + each.bytes, 0);
  letGo(seq: number, most: number): void {
    for (let first = this.changes[0]; first; first = this.changes[0]) {
      if (first.seq > seq && this.bytes() <= most) return;
      this.changes = this.changes.slice(1);
      if (first.kind === "pages") this.removed.push(first.file);
    }
  }
}

/** The same numbers at every run (mulberry32). */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

const touch = (seq: number, path: string): WaitingChange => ({
  kind: "touch",
  seq,
  at: seq,
  path,
  bytes: path.length,
});
const pages = (seq: number, bytes: number): WaitingChange => ({
  kind: "pages",
  seq,
  at: seq,
  path: "firstmate.db",
  pageSize: 4096,
  dbPages: 1,
  file: `kept-${seq}`,
  bytes,
});

describe("the changes waiting for a copy", () => {
  it.each([1, 2, 3, 4])(
    "reads as a plain list would after every step of adding, giving and letting go, in run %i",
    (seed) => {
      const next = numbers(seed);
      const waiting = new WaitingChanges();
      const plain = new PlainList();
      const removed: string[] = [];
      let seq = 0;
      for (let step = 0; step < 400; step++) {
        const newest = seq;
        const oldest = plain.changes[0]?.seq ?? newest + 1;
        const within = oldest - 1 + next(newest - oldest + 3);
        const act = next(8);
        if (act < 4) {
          // A burst now and then, long enough that the list is cut.
          for (let more = next(12) === 0 ? 700 : 1 + next(4); more > 0; more--) {
            const path = `file-${next(2000)}`;
            if (next(5) > 0 && plain.carries(path)) continue;
            const change = next(6) === 0 ? pages(++seq, next(50)) : touch(++seq, path);
            // The stream adds no second touch of a file one still carries.
            if (change.kind === "touch" && plain.carries(path)) {
              seq -= 1;
              continue;
            }
            waiting.push(change);
            plain.changes.push(change);
          }
        } else if (act < 6) {
          const through = Math.min(within + next(300), newest);
          waiting.give(through);
          plain.given = Math.max(plain.given, through);
        } else if (act === 6 && next(4) === 0) {
          waiting.give(newest);
          plain.given = Math.max(plain.given, newest);
        } else {
          const most = next(3) === 0 ? next(plain.bytes() + 1) : Number.POSITIVE_INFINITY;
          removed.push(...waiting.letGo(within, most));
          plain.letGo(within, most);
        }
        expect(waiting.length).toBe(plain.changes.length);
        expect(waiting.oldest).toBe(plain.changes[0]?.seq);
        expect(waiting.bytes).toBe(plain.bytes());
        expect(removed).toEqual(plain.removed);
        const from = within + next(3) - 1;
        expect([...waiting.after(from)]).toEqual(plain.changes.filter((each) => each.seq > from));
        for (let index = 0; index < 20; index++) {
          const path = `file-${next(2000)}`;
          expect(waiting.carries(path), `${path} at step ${step}`).toBe(plain.carries(path));
        }
      }
      // The run cut the array, so the places it found were found past a cut.
      expect(seq).toBeGreaterThan(4096);
    },
  );

  it("begins again at the first number with nothing carried, and names every kept file it had", () => {
    const waiting = new WaitingChanges();
    waiting.push(pages(1, 10));
    waiting.push(touch(2, "a"));
    waiting.push(pages(3, 10));
    waiting.give(1);
    expect(waiting.clear()).toEqual(["kept-1", "kept-3"]);
    expect([waiting.length, waiting.bytes, waiting.carries("a")]).toEqual([0, 0, false]);
    waiting.push(touch(1, "a"));
    expect(waiting.carries("a")).toBe(true);
    expect([...waiting.after(0)].map((each) => each.seq)).toEqual([1]);
  });

  it("does less work to let go of 20,000 of 400,000 waiting, 2,000 at a time, than half of what adding them took", () => {
    const work = (run: () => void): number => {
      const before = process.cpuUsage();
      run();
      const { user, system } = process.cpuUsage(before);
      return user + system;
    };
    const waiting = new WaitingChanges();
    const changes = Array.from({ length: 400_000 }, (_, index) =>
      touch(index + 1, `crewmates/t1/evidence/world/file-${index}.ts`),
    );
    const adding = work(() => {
      for (const change of changes) waiting.push(change);
    });
    // Moving the rest of the list for each change let go took several times what adding them all did.
    const lettingGo = work(() => {
      for (let seq = 2_000; seq <= 20_000; seq += 2_000) {
        waiting.give(seq);
        waiting.letGo(seq, Number.POSITIVE_INFINITY);
      }
    });
    expect(waiting.oldest).toBe(20_001);
    expect(lettingGo).toBeLessThan(adding / 2);
  });
});
