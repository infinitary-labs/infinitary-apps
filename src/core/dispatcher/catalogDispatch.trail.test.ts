import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost } from "../../../tests/helpers/bootedCore";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { startCore } from "../index";
import { catalogRefreshesSettled } from "../pi/modelRuntime";
import { ViewWindows } from "../viewWindows";
import { createActionTrail } from "./actionTrail";
import { type CoreHandlers, createCatalogDispatch } from "./catalogDispatch";

// The Scheduler has already supplied its words when the Decisions write runs; that
// write must leave them in place for the Automation change's Activity line.
it("keeps an Automation change's Activity words when a Decisions write runs beside it", async () => {
  vi.stubEnv("PI_OFFLINE", "1");
  const userData = scratchDir("catalog-trail-");
  const core = await startCore(fakeHost(userData).host);
  const automation: { said: string | undefined } = { said: undefined };
  let said: () => void = () => undefined;
  const hasSaid = new Promise<void>((resolve) => {
    said = resolve;
  });
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let paused = false;
  const handlers = {
    "inf:automation:list": () => ({
      rules: paused
        ? [{ id: "digest", name: "Digest", state: "paused", prompt: "Send the digest" }]
        : [],
    }),
    "inf:automation:pause-all": async () => {
      automation.said = "Paused every running automation.";
      said();
      await held;
      paused = true;
      return { paused: 2 };
    },
    "inf:decisions:key:set": (id: "jev", key: string) => core.services.decisions.setKey(id, key),
  } as unknown as CoreHandlers;
  try {
    const dispatch = createCatalogDispatch({
      services: core.services,
      handlers,
      ...createActionTrail(core.services, {}),
      automation,
      viewWindows: new ViewWindows({ liveToView: () => false }),
    });
    const operations = () => core.services.tasks.list().filter((task) => task.kind === "operation");
    const before = operations().length;
    const pausing = dispatch("inf:automation:pause-all" as never, [], {
      kind: "firstmate",
      wake: "captain",
      action: "automation-pause-all",
      evidence: "Please.",
    });
    await hasSaid;
    await dispatch("inf:decisions:key:set" as never, ["jev", "ts-stand-in-0000000000"], {
      kind: "captain",
    });
    release();
    await pausing;
    expect(
      operations()
        .slice(before)
        .map((task) => task.title),
    ).toContain("Paused every running automation.");
  } finally {
    await core.dispose();
    await catalogRefreshesSettled();
    rmSync(userData, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 10_000);
