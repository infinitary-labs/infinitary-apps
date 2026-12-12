import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { stageRecovery } from "./recoveryStage";

// Intent: Windows refuses fsync on a folder with EPERM, which made taking
// over, restoring and starting Secrets over answer "unavailable". Staging keeps
// going past a refused folder sync; a refused sync of a file the stage writes
// (the journal, private files) still fails it. The real filesystem runs; only
// the refusal is injected, as Windows gives it.
const refusal = vi.hoisted(() => ({ on: "none" as "none" | "directory" | "file" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        const kind = (await handle.stat()).isDirectory() ? "directory" : "file";
        if (refusal.on === kind)
          throw Object.assign(new Error("operation not permitted, fsync"), { code: "EPERM" });
        return sync();
      };
      return handle;
    },
  };
});

afterEach(() => {
  refusal.on = "none";
});

const history = { entries: [], recovered: [] };

describe("stageRecovery folder sync", () => {
  it("stages a fresh generation when the platform refuses to sync a folder", async () => {
    refusal.on = "directory";
    const base = scratchDir("recovery-stage-");
    const stage = await stageRecovery(base, undefined, history, 1_000);
    expect(await readdir(join(base, "recovered"))).toHaveLength(1);
    await stage.dispose();
  });

  it("still refuses staging when a file sync is refused", async () => {
    refusal.on = "file";
    const base = scratchDir("recovery-stage-");
    const stage = stageRecovery(base, undefined, history, 1_000);
    await expect(stage).rejects.toThrow("Recovery staging could not be completed.");
  });
});
