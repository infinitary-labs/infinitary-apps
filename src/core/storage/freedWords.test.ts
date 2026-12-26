import { expect, it } from "vitest";
import { promisesRun } from "../../../tests/helpers/heldLogThread";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PersonalStore } from "../personal/personalStore";
import { openDatabase } from "./db";
import { FreedWords } from "./freedWords";
import { foldLogOffThread } from "./logFold";
import { SettingsStore } from "./settingsStore";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * INF-18776: words past their days "can no longer be read from the raw
 * bytes", with "no lasting slowdown to writes". What a pass clears is
 * `freedWords.property.test.ts`'s; this is when one is made: soon after words
 * went, and no more often than that needs.
 */
it("clears an hour after words went, daily while words from outside are kept, and otherwise never", async () => {
  const db = openDatabase(scratchDir("infinitary-freed-words-when-"));
  let lookAtLog = () => {};
  const stop = foldLogOffThread(db, {
    repeat: (_every, run) => {
      lookAtLog = run;
      return () => {};
    },
  });
  const settings = new SettingsStore(db);
  let clock = 1_798_000_000_000;
  let holds = false;
  /** Words freed while a pass runs, once. */
  let duringPass = () => {};
  const start = () =>
    new FreedWords({
      db,
      state: {
        get: () => settings.getFreedWords(),
        set: (state) => settings.setFreedWords(state),
      },
      holds: () => holds,
      now: () => clock,
      log: (line) => {
        throw new Error(line);
      },
      pause: async () => {
        duringPass();
        duringPass = () => {};
      },
    });
  let freed = start();
  /** Whether the look `ms` after the last one made a pass. */
  const clearsAfter = async (ms: number): Promise<boolean> => {
    clock += ms;
    const pass = freed.look();
    let ended = !pass;
    void pass?.then(() => {
      ended = true;
    });
    while (!ended) {
      lookAtLog();
      await promisesRun();
    }
    return pass !== undefined;
  };

  // A record from before the app cleared any, whatever it holds now.
  expect(await clearsAfter(0), "first look").toBe(true);
  expect(await clearsAfter(30 * DAY), "nothing from outside").toBe(false);
  holds = true;
  expect(await clearsAfter(MINUTE), "words kept, last cleared a month ago").toBe(true);
  expect(await clearsAfter(DAY - MINUTE), "within the day").toBe(false);
  expect(await clearsAfter(MINUTE), "a day later").toBe(true);

  const panels = new PersonalStore(db, () => clock);
  freed.freeing(() => panels.list("inbox-glance"));
  expect(await clearsAfter(HOUR), "a look at a panel's values that deleted none").toBe(false);
  panels.set("inbox-glance", "thread-1", "The lease for 14 Harbour Street ends in May.");
  freed.freeing(() => panels.delete("inbox-glance", "thread-1"));
  expect(await clearsAfter(MINUTE), "more than an hour after the last pass").toBe(true);

  freed.freed();
  expect(await clearsAfter(HOUR - MINUTE), "within the hour").toBe(false);
  // The app ended and started again before the hour was over.
  freed = start();
  duringPass = () => freed.freed();
  expect(await clearsAfter(MINUTE), "an hour after the last pass").toBe(true);
  expect(await clearsAfter(HOUR), "words went while that pass ran").toBe(true);
  expect(await clearsAfter(HOUR), "none went since").toBe(false);
  expect(await clearsAfter(-DAY), "the computer's clock was set back").toBe(true);
  await stop();
  db.close();
});
