import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMPUTER_COMMAND } from "@shared/computerUse";
import { beforeAll, expect, it, vi } from "vitest";
import { shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { gate, model, placedWorldHooks, world } from "../../../tests/helpers/placedWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ScriptedComputer, scriptedApp } from "../../../tests/helpers/scriptedComputer";
import { deviceComputerUse } from "../computers/computerUse";
import { sayComputerUsePolicy } from "../computerUse/computersPolicy";
import { createManagedPolicy } from "../policy/managedPolicy";

/**
 * Computer use for a task that runs on a computer that runs work
 * (docs/computer-use.md, "On a computer that runs work"), through the real
 * run, command process and connection, with a tool that has no screen.
 */

// Integration budget (docs/test-cohorts.md): each command starts the real launcher.
vi.setConfig({ testTimeout: 30_000 });
placedWorldHooks({ now: Date.now, reset: () => undefined });

let entry: string;
beforeAll(async () => {
  entry = await bundleAxiProcess();
}, 60_000);

const TASK = "t-app";

it("lets a task use one app there, until the home stops it or either computer's policy does", async () => {
  const tool = new ScriptedComputer([scriptedApp("com.example.notes", "Notes", 10, 1)]);
  tool.writePicture = (file) => writeFileSync(file, "png");
  const policyDir = scratchDir("infinitary-placed-policy-");
  const ownPolicy = await createManagedPolicy({ standIns: { policyDir } });
  const at = await world(undefined, {
    taskChannel: entry,
    ownPolicy,
    computerUse: {
      permission: { available: () => true, app: () => true, pointer: () => false },
      tool: { adapter: tool, apps: async () => tool.apps },
    },
  });
  const turn = gate();
  model([{ text: "Done.", held: turn.held }]);
  try {
    await at.start(TASK);
    await expect.poll(() => at.shellOf(TASK)).toBeDefined();
    const run = (...words: string[]) => shell(at.shellOf(TASK), words, {}, COMPUTER_COMMAND);
    const open = () => run("open", "Notes", "--reason", "the task is about it");
    const running = () => tool.sessions.filter(({ over }) => !over).length;

    // The home has not said its policy yet.
    expect((await open()).stdout).toContain("has not said yet");
    let off = false;
    let changed = () => {};
    const { devices } = at.home();
    sayComputerUsePolicy({
      devices: {
        ask: devices.ask.bind(devices),
        version: devices.version.bind(devices),
        // The world's computer came into reach before this began to listen.
        onWorkDevice: (listener) => {
          listener({ deviceId: at.deviceId, contact: "in-reach" });
          return devices.onWorkDevice(listener);
        },
      },
      off: () => off,
      onPolicy: (listener) => {
        changed = listener;
      },
    });
    await expect.poll(async () => (await open()).exitCode).toBe(0);

    expect((await run("screenshot", "--reason", "to see it")).exitCode).toBe(0);
    const { evidence } = at.folders(TASK);
    expect(readdirSync(evidence).filter((name) => name.endsWith(".png"))).toHaveLength(1);

    const there = deviceComputerUse({
      deviceId: at.deviceId,
      name: () => "Mac mini",
      changes: () => devices.version(at.deviceId)?.changes,
      ask: (channel, args) => devices.ask(at.deviceId, channel, args),
    });
    // Stopped in the middle of an action, which never gets its answer.
    const [ref] = /g\d+:e\d+/.exec((await run("snapshot")).stdout) ?? [];
    tool.before = ({ tool: call }) => (call === "act" ? new Promise(() => undefined) : undefined);
    const clicked = run("click", `@${ref}`);
    await expect.poll(() => tool.acts().length, { timeout: 5_000 }).toBe(1);
    expect(await there.stop(TASK)).toBe(true);
    expect(running()).toBe(0);
    expect((await clicked).stdout).toContain("OUTCOME_UNKNOWN");
    expect((await run("windows")).stdout).toContain("no app open");
    expect(tool.acts()).toHaveLength(1);

    await open();
    expect(running()).toBe(1);
    off = true;
    changed();
    await expect.poll(running).toBe(0);
    expect((await open()).stdout).toContain("POLICY_LOCKED");
    off = false;
    changed();
    await expect.poll(async () => (await open()).exitCode).toBe(0);

    writeFileSync(
      join(policyDir, "managed-policy.json"),
      JSON.stringify({ disableComputerUse: true }),
    );
    await ownPolicy.refresh();
    await expect.poll(running).toBe(0);
    expect((await open()).stdout).toContain("POLICY_LOCKED");
  } finally {
    turn.open();
    ownPolicy.stop();
  }
});

it("ends the app there as the task's conversation closes, and as the computer's work stops", async () => {
  const tool = new ScriptedComputer([scriptedApp("com.example.notes", "Notes", 10, 1)]);
  const at = await world(undefined, {
    taskChannel: entry,
    computerUse: {
      permission: { available: () => true, app: () => true, pointer: () => false },
      tool: { adapter: tool, apps: async () => tool.apps },
    },
  });
  const turns = [gate(), gate()];
  model(turns.map(({ held }) => ({ text: "Done.", held })));
  const running = () => tool.sessions.filter(({ over }) => !over).length;
  const openIn = async (task: string) => {
    await at.start(task);
    await expect.poll(() => at.shellOf(task)).toBeDefined();
    const words = ["open", "Notes", "--reason", "the task is about it"];
    expect((await shell(at.shellOf(task), words, {}, COMPUTER_COMMAND)).exitCode).toBe(0);
    expect(running()).toBe(1);
  };
  try {
    const { devices } = at.home();
    await devices.ask(at.deviceId, "inf:computer-use:policy", [{ disabled: false }]);
    // Read at once after each: the watch, every five seconds, would end it too.
    await openIn(TASK);
    await devices.ask(at.deviceId, "inf:session:close", [{ orderId: "close-app", task: TASK }]);
    expect(running()).toBe(0);
    await openIn("t-app-next");
    await at.stopComputer();
    expect(running()).toBe(0);
  } finally {
    for (const turn of turns) turn.open();
  }
});

it("gives a task there no command as the app ships, and keeps no tool", async () => {
  const at = await world(undefined, { taskChannel: entry });
  const turn = gate();
  model([{ text: "Done.", held: turn.held }]);
  try {
    await at.start(TASK);
    await expect.poll(() => at.shellOf(TASK)).toBeDefined();
    const { devices } = at.home();
    await devices.ask(at.deviceId, "inf:computer-use:policy", [{ disabled: false }]);
    const answer = await shell(at.shellOf(TASK), ["apps"], {}, COMPUTER_COMMAND);
    expect(answer.exitCode).toBe(1);
    expect(answer.stdout).toContain("NO_TOOL");
    expect(existsSync(join(at.dataDir, "computer-use"))).toBe(false);
  } finally {
    turn.open();
  }
});
