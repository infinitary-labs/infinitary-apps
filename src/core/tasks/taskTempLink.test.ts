import { lstatSync, readlinkSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { removeTaskTempLink, taskTempLink, taskTempLinkPath } from "./taskTempLink";

describe("taskTempLink (short alias for a task's temporary folder)", () => {
  it("creates a short link to the folder, reuses it, and removes it", () => {
    const dir = scratchDir("infinitary-task-link-");
    const link = taskTempLink(dir);
    expect(link).toBe(taskTempLinkPath(dir));
    expect(link).not.toBe(dir);
    expect(readlinkSync(link)).toBe(resolve(dir));
    expect(taskTempLink(dir)).toBe(link);
    removeTaskTempLink(dir);
    expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined();
  });

  it("removes a dangling link whose folder is gone when it builds a new link", () => {
    const staleTarget = scratchDir("infinitary-task-link-gone-");
    const stale = taskTempLinkPath(staleTarget);
    symlinkSync(
      join(staleTarget, "missing"),
      stale,
      process.platform === "win32" ? "junction" : "dir",
    );
    const dir = scratchDir("infinitary-task-link-new-");
    const link = taskTempLink(dir);
    expect(lstatSync(stale, { throwIfNoEntry: false })).toBeUndefined();
    expect(link).toBe(taskTempLinkPath(dir));
    removeTaskTempLink(dir);
  });
});
