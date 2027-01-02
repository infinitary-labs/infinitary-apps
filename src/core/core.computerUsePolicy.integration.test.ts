import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fakeHost, serveConnection } from "../../tests/helpers/bootedCore";
import { join_, person } from "../../tests/helpers/helperHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { ScriptedComputer } from "../../tests/helpers/scriptedComputer";
import { NOTHING_ALLOWED } from "./computerUse/permission";
import { startHelper } from "./helper/run";
import { startCore } from "./index";
import { createManagedPolicy } from "./policy/managedPolicy";

// Integration budget (docs/test-cohorts.md): boots a whole core and joins a computer to it.
vi.setConfig({ testTimeout: 30_000 });

/**
 * The home says its organization's disableComputerUse to each computer that
 * runs its work (docs/computer-use.md, "On a computer that runs work"), from
 * the app's own start: a home that never says it leaves computer use refused
 * on every one of them.
 */
it("says its computer use policy to a computer that joins, and again on a change", async () => {
  const policyDir = scratchDir("infinitary-home-policy-");
  const say = (disabled: boolean) =>
    writeFileSync(
      join(policyDir, "managed-policy.json"),
      JSON.stringify({ disableComputerUse: disabled }),
    );
  say(true);
  vi.stubEnv("INFINITARY_MANAGED_POLICY_DIR", policyDir);
  const core = await startCore(fakeHost(scratchDir("infinitary-home-")).host);
  const ownPolicy = await createManagedPolicy({
    standIns: { policyDir: scratchDir("infinitary-work-policy-") },
  });
  const served = await serveConnection(core);
  const detach = core.services.workDevices.attach(served.connection);
  const dataDir = scratchDir("infinitary-work-");
  const kept = join(dataDir, "home-computer-use.json");
  const heard = () =>
    existsSync(kept) ? JSON.parse(readFileSync(kept, "utf8")).disabled : undefined;
  let run: { stop: () => unknown } | undefined;
  try {
    const { link } = await core.dispatch("inf:devices:invite", [{ kind: "work", at: served.at }]);
    await served.connection.settled();
    const joined = await join_(link, dataDir, person().io);
    if (!joined.ok) throw new Error(joined.reason);
    const started = startHelper({
      dataDir,
      say: () => {},
      retryMs: [20],
      managedPolicy: ownPolicy,
      computerUse: {
        permission: NOTHING_ALLOWED,
        tool: { adapter: new ScriptedComputer([]), apps: async () => [] },
      },
    });
    if (!started.ok) throw new Error(started.reason);
    run = started.run;
    await expect.poll(heard, { timeout: 10_000 }).toBe(true);
    say(false);
    await core.services.policy.refresh();
    await expect.poll(heard, { timeout: 10_000 }).toBe(false);
  } finally {
    await run?.stop();
    ownPolicy.stop();
    detach();
    await served.connection.close();
    await core.dispose();
    vi.unstubAllEnvs();
  }
});
