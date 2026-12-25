import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { leaveAsBefore, WORK } from "../../../tests/helpers/handedOverCopy";
import { handOver, MOVE, world } from "../../../tests/helpers/workTakeoverWorld";
import { git } from "../workspace/git";
import { ARRIVING_FILE } from "./arriving";
import { repairHandedOver } from "./handOverRepair";
import { HOME_ARRIVING_DIR } from "./record";
import { setAsideOnWork } from "./setAside";

/**
 * INF-14072: a computer whose work an earlier version handed over, leaving
 * behind what a working copy's index and history log name, is repaired from
 * the clone the hand-over set aside.
 * INF-17241: the clones go once that is done, also on a computer the first
 * mate left before its own look (the review's finding
 * left-computer-copy-never-freed).
 */

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const TIMEOUT_MS = 10_000;

describe("the repair of an earlier version's hand-over", () => {
  it(
    "brings what it left behind, so git's cleanup finishes again, trying again at the next start when the clone could not be read",
    async () => {
      const at = await world();
      const replaced = await git(at.copy, ["rev-parse", "HEAD"]);
      await WORK.amend(at.copy, "Hello again");
      await WORK.rebase(at.copy, "Hello");
      await handOver(at);
      await leaveAsBefore(at.copy, at.project);
      const cleanUp = () => git(at.project, ["gc", "--quiet"]);
      await expect(cleanUp()).rejects.toThrow("unable to read");

      const config = join(at.homeData, "moved-away", MOVE, "work/repos/project/.git/config");
      const whole = readFileSync(config, "utf8");
      writeFileSync(config, "not a git config\n");
      const lines: string[] = [];
      await repairHandedOver(at.homeData, (line) => lines.push(line));
      expect(lines.at(-1)).toContain("could not check what the working copy of t1 names");
      await expect(cleanUp()).rejects.toThrow("unable to read");

      writeFileSync(config, whole);
      await repairHandedOver(at.homeData, () => {});
      await cleanUp();
      expect(await git(at.copy, ["show", `${replaced}:page.html`])).toBe("<h1>Hello there</h1>");
    },
    TIMEOUT_MS,
  );

  it(
    "is made by the work run where the first mate has left, so the clones can go, and never while one lives or is arriving there",
    async () => {
      const at = await world();
      const replaced = await git(at.copy, ["rev-parse", "HEAD"]);
      await WORK.amend(at.copy, "Hello again");
      await handOver(at);
      await leaveAsBefore(at.copy, at.project);
      const early: string[] = [];
      const start = (log: string[]) =>
        setAsideOnWork({
          dataDir: at.workDir,
          homeKey: "home-key",
          deleteInBackground: (dir) => rmSync(dir, { recursive: true, force: true }),
          log: (line) => log.push(line),
        });
      const needed = async (ask: ReturnType<typeof start>) =>
        (await ask([{}])).folders.find(({ move }) => move === MOVE)?.needed;

      // The first mate lives here, then left, then another is arriving.
      await start(early)([{}]);
      const left = join(at.homeData, "moved-away", "move-2");
      mkdirSync(left);
      renameSync(join(at.homeData, "firstmate.db"), join(left, "firstmate.db"));
      const arriving = join(at.workDir, HOME_ARRIVING_DIR, "move-3");
      mkdirSync(arriving, { recursive: true });
      writeFileSync(join(arriving, ARRIVING_FILE), "{}");
      expect(await needed(start(early))).toBe(true);

      rmSync(arriving, { recursive: true });
      const lines: string[] = [];
      const ask = start(lines);
      await vi.waitFor(async () => expect(await needed(ask)).toBe(false), TIMEOUT_MS / 2);
      expect(lines).toEqual([expect.stringContaining("its project lacked")]);
      expect(early).toEqual([]);

      await ask([{ remove: MOVE }]);
      expect(existsSync(join(at.homeData, "moved-away", MOVE))).toBe(false);
      await git(at.project, ["gc", "--quiet"]);
      expect(await git(at.copy, ["show", `${replaced}:page.html`])).toBe("<h1>Hello there</h1>");
    },
    TIMEOUT_MS,
  );
});
