import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { removeAbandonedFileViews } from "./fileViewCleanup";

// The captain asked that verified temporary copies not outlive their viewer.
it("removes a stopped process's staged copy without touching an active process's copy", async () => {
  const root = await mkdtemp(join(tmpdir(), "inf-view-cleanup-"));
  try {
    const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const pid = child.pid;
    if (!pid) throw new Error("The disposable process did not start");
    await once(child, "exit");
    const old = await mkdtemp(join(root, `view-${pid}-`));
    const active = await mkdtemp(join(root, `view-${process.pid}-`));
    const report = await readFile("tests/fixtures/pdf/boiler-service-report.pdf");
    await writeFile(join(old, "file"), report);
    await writeFile(join(active, "file"), report);
    await removeAbandonedFileViews(root);
    expect(await readdir(root)).toEqual([basename(active)]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
