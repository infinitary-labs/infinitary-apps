import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { UNMANAGED } from "@shared/managedPolicy";
import { placedTaskFolders } from "@shared/work";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ScriptedComputer } from "../../../tests/helpers/scriptedComputer";
import { startWorkComputerUse } from "./computerUse";

// Intent: docs/computer-use.md, "On a computer that runs work": a word that turns computer use off
// holds from the moment it arrives, and one that turns it on holds once it is on the disk.
it("is off at once when the home's word cannot be saved, and on only once it is", async () => {
  const dataDir = scratchDir("infinitary-work-word-");
  const file = join(dataDir, "home-computer-use.json");
  const work = await startWorkComputerUse({
    dataDir,
    homeDevice: "grant-1",
    tasks: { folders: (task) => placedTaskFolders(join(dataDir, "tasks"), task), open: () => [] },
    policy: { current: () => UNMANAGED, subscribe: () => () => undefined },
    tool: { adapter: new ScriptedComputer([]), apps: async () => [] },
  });
  const say = (disabled: boolean) => work.answer("inf:computer-use:policy", [{ disabled }]);
  // A folder where the file goes refuses every save.
  mkdirSync(file);
  await expect(say(true)).rejects.toThrow();
  expect(work.off()).toBe(true);
  await expect(say(false)).rejects.toThrow();
  expect(work.off()).toBe(true);
  rmSync(file, { recursive: true });
  await say(false);
  expect(work.off()).toBe(false);
  await work.close();
});
