import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { handOver, world } from "../../../tests/helpers/workTakeoverWorld";
import { MemoryComputer } from "../../../tests/worker-environments/memoryRuntime";
import { ContainerDriver } from "../../../worker-environments/drivers/container/driver.ts";
import { inProcess } from "../environments/containerDriver";
import { DriverHost } from "../environments/driverHost";
import { endJoinedContainers } from "./joinedContainers";

/**
 * INF-18976's goal, "Close ... destroys only its own container", and its
 * review: a first mate that takes over its computer's work service must find
 * the containers that service opened, since no task closes them any more. The
 * driver is the real one, over a runtime kept in memory.
 */

// Integration budget (docs/test-cohorts.md): the hand-over lays out real git repositories.
vi.setConfig({ testTimeout: 15_000 });

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const hosted = (computer: MemoryComputer, owner: string) =>
  new DriverHost({
    driver: { command: "/bin/false", args: [] },
    owner,
    connect: () => inProcess(new ContainerDriver(computer.runtime("app"), computer.ledger())),
  });

const spec = {
  base: { image: "debian:12" },
  network: { egress: "open" as const },
  workspace: { mode: "inside" as const, path: "/work" },
};

/** Runs `run` with a program named `docker` on the search path, so that one counts as installed. */
async function withDocker(run: () => Promise<void>): Promise<void> {
  const bin = join(scratchDir("infinitary-joined-bin-"), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), "", { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    await run();
  } finally {
    process.env.PATH = path;
  }
}

it("destroys the containers of the service it took over, and no other", async () => {
  const at = await world();
  const computer = new MemoryComputer();
  await hosted(computer, "service").create("t1-aaaa1111", spec);
  await hosted(computer, "first mate").create("t1-bbbb2222", spec);
  const [left, own] = [...computer.containers.keys()];
  // The driver's own record of the service's containers, which says a runtime was used here.
  mkdirSync(join(at.workDir, "environments", "docker"), { recursive: true });
  writeFileSync(join(at.workDir, "environments", "docker", "t1-aaaa1111.json"), "{}\n");
  await handOver(at);
  expect(existsSync(join(at.workDir, "environments", "docker", "t1-aaaa1111.json"))).toBe(true);

  const end = () =>
    endJoinedContainers({
      homeData: at.homeData,
      resourcesDir: ".",
      log: () => {},
      hostOf: () => hosted(computer, "service"),
    });
  await withDocker(async () => {
    await end();
    expect(left).toBeDefined();
    expect([...computer.containers.keys()]).toEqual([own]);

    // A computer that ran no container has nothing to ask a runtime for.
    renameSync(join(at.workDir, "environments"), join(at.workDir, "gone"));
    await hosted(computer, "service").create("t2-cccc3333", spec);
    await end();
    expect(computer.containers.size).toBe(2);
  });
});

it("keeps a container of the service it took over that may hold work, stopped", async () => {
  const at = await world();
  const computer = new MemoryComputer();
  await hosted(computer, "service").create("t1-aaaa1111", spec);
  mkdirSync(join(at.workDir, "environments", "docker"), { recursive: true });
  writeFileSync(
    join(at.workDir, "tasks", "t1", "environment.json"),
    JSON.stringify({
      runtime: "docker",
      id: "t1-aaaa1111",
      spec: { ...spec, workspace: { mode: "inside", path: at.copy } },
      entered: { kept: [], lent: [] },
    }),
  );
  await handOver(at);
  await withDocker(async () => {
    // Each start of the first mate sweeps again.
    for (const _ of [1, 2])
      await endJoinedContainers({
        homeData: at.homeData,
        resourcesDir: ".",
        log: () => {},
        hostOf: () => hosted(computer, "service"),
      });
  });
  expect([...computer.containers.values()].map(({ running }) => running)).toEqual([false]);
});
