import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { fakeHost } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { containerStays } from "./environments/keptContainers";
import { containersLeftToTell } from "./homeMove/leftContainers";
import { type Core, startCore } from "./index";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.setConfig({ testTimeout: 60_000 });

let core: Core | undefined;
afterEach(() => core?.dispose());

/** Intent: INF-25897. Nobody closes those tasks' containers later, so this is where the person hears that one stayed. */
it("the first start after a hand-over says once in Activity which container stayed, what it holds and where the rest is", async () => {
  process.env.PI_OFFLINE = "1";
  const userDataDir = scratchDir("infinitary-core-containers-left-");
  const stays = containerStays({
    at: { runtime: "docker", name: "infinitary-t1" },
    holds: "tools/kit",
    folder: "/work/worktrees/t1",
  });
  writeFileSync(join(userDataDir, "containers-left.json"), `${JSON.stringify([stays])}\n`);
  const said = async () => {
    core = await startCore(fakeHost(userDataDir).host);
    // The note goes once its line is in Activity.
    await vi.waitFor(
      async () => expect(await containersLeftToTell(userDataDir)).toEqual([]),
      10_000,
    );
    const lines = (await core.dispatch("inf:feed:recent", [])).map((entry) => entry.text);
    await core.dispose();
    core = undefined;
    return lines.filter((line) => line.includes("infinitary-t1"));
  };
  const first = await said();
  expect(first).toEqual([
    expect.stringMatching(
      /infinitary-t1.*tools\/kit.*\/work\/worktrees\/t1|\/work\/worktrees\/t1.*tools\/kit/,
    ),
  ]);
  // The next start still shows that line and adds it no second time.
  expect(await said()).toEqual(first);
});
