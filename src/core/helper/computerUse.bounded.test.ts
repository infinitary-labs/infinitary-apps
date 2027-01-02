/**
 * The rule computer use keeps on a computer that runs work (docs/computer-use.md, "On a computer
 * that runs work"): no command reaches an app there while that computer's own policy or its home's
 * last word has computer use off, before this home has said its policy, or after a stop until the
 * task opens the app anew.
 * A bounded check on the real `startWorkComputerUse` and the home's real `sayComputerUsePolicy`,
 * through a tool that obeys every call it gets. Each call is judged here, from what each side was
 * told, never from what either decided.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { NO_POLICY, UNMANAGED } from "@shared/managedPolicy";
import { placedTaskFolders } from "@shared/work";
import { computerUseOrders, isComputerUseOrderChannel } from "@shared/workComputerUse";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ScriptedComputer, scriptedApp } from "../../../tests/helpers/scriptedComputer";
import { deviceComputerUse } from "../computers/computerUse";
import { sayComputerUsePolicy } from "../computerUse/computersPolicy";
import { DeviceOutOfReachError } from "../connection/connection";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";
import { startWorkComputerUse, type WorkComputerUse } from "./computerUse";

const NOTES = "com.example.notes";
const TASK = "task-a";
/** Three events hold a cause, what it changes and a try after it; one more takes many times as long. */
const BOUND = 3;
const CHANGES = [...CONTRACT_CHANGES.names];

const EVENTS = [
  "the task opens the app",
  "the task acts",
  "the task acts slowly",
  "the slow action goes on",
  "the home turns it off",
  "the home turns it on",
  "this computer turns it off",
  "this computer turns it on",
  "the home stops it",
  "the link drops",
  "the link drops before the next answer",
  "the link comes back",
  "the computer restarts",
  "the computer joins its home anew",
] as const;
type Event = (typeof EVENTS)[number];

let run = 0;
let acted = 0;

/** What broke the rule in this order, or "nothing" when its last event had nothing to act on. */
async function broken(root: string, events: readonly Event[]): Promise<string | undefined> {
  run += 1;
  const dataDir = join(root, String(run));
  mkdirSync(dataDir);
  const tool = new ScriptedComputer([scriptedApp(NOTES, "Notes", 10, 1)]);
  const wrong: string[] = [];

  // What each side was told, as this check alone keeps it.
  let homeOff = false;
  let ownOff = false;
  /** The home's last word that reached this computer, under the grant it joined with now. */
  let word: boolean | undefined;
  let stopped = false;

  let holding = false;
  let go: (() => void) | undefined;
  let last = "";
  tool.before = (call) => {
    if (ownOff) wrong.push(`under this computer's policy: ${call.tool}`);
    if (word === undefined) wrong.push(`before the home said its policy: ${call.tool}`);
    if (word) wrong.push(`under the home's policy: ${call.tool}`);
    if (stopped) wrong.push(`after a stop: ${call.tool}`);
    if (call.tool === "act") acted += 1;
    // The last thing asked before an action goes: from it on, only the check beside the call is left.
    const before = last;
    last = call.tool;
    if (!holding || call.tool !== "screen" || before !== "windows") return;
    holding = false;
    return new Promise<void>((done) => {
      go = done;
    });
  };

  // --- This computer ---
  let grant = 1;
  const ownListeners = new Set<() => void>();
  let work: WorkComputerUse;
  const start = () =>
    startWorkComputerUse({
      dataDir,
      homeDevice: `grant-${grant}`,
      tasks: {
        folders: (task) => placedTaskFolders(join(dataDir, "tasks"), task),
        open: () => [TASK],
      },
      policy: {
        current: () =>
          ownOff
            ? { ...UNMANAGED, effective: { ...NO_POLICY, disableComputerUse: true } }
            : UNMANAGED,
        subscribe: (listener) => {
          const told = () => listener(UNMANAGED);
          ownListeners.add(told);
          return () => ownListeners.delete(told);
        },
      },
      permission: { available: () => true, app: () => true, pointer: () => true },
      tool: { adapter: tool, apps: async () => tool.apps },
    });
  work = await start();
  // A command handed out earlier stays in the task's hands.
  const command: NonNullable<ReturnType<WorkComputerUse["forTask"]>> = {
    run: async (op, input) => {
      const given = work.forTask(TASK);
      if (!given) throw new Error("the task has no command");
      return given.run(op, input);
    },
  };

  // --- The link, and the home ---
  let inReach = false;
  let losesAnswer = false;
  let asking = 0;
  const ask: WorkDevices["ask"] = async (_deviceId, channel, args) => {
    if (!inReach) throw new DeviceOutOfReachError();
    if (!isComputerUseOrderChannel(channel)) throw new Error(`${channel} is another order`);
    asking += 1;
    try {
      const sent = JSON.parse(JSON.stringify(args)) as unknown;
      if (channel === "inf:computer-use:policy")
        word = computerUseOrders[channel].request.parse(sent)[0].disabled;
      else stopped = true;
      const answer = await work.answer(channel, sent);
      if (losesAnswer) {
        losesAnswer = false;
        drop();
      }
      if (!inReach) throw new DeviceOutOfReachError();
      return answer;
    } finally {
      asking -= 1;
    }
  };
  let hear: Parameters<WorkDevices["onWorkDevice"]>[0] = () => undefined;
  let homeChanged = () => {};
  let said: boolean | undefined;
  sayComputerUsePolicy({
    devices: {
      ask: async (...order) => {
        const answer = await ask(...order);
        said = word;
        return answer;
      },
      onWorkDevice: (listener) => {
        hear = listener;
        return () => undefined;
      },
      version: () => ({ contract: "16.0.0", takesWork: true, changes: CHANGES }),
    },
    off: () => homeOff,
    onPolicy: (listener) => {
      homeChanged = listener;
    },
    retryMs: 1,
  });
  const fromHome = deviceComputerUse({
    deviceId: "mini",
    name: () => "Mac mini",
    changes: () => CHANGES,
    ask: (channel, args) => ask("mini", channel, args),
  });
  const drop = () => {
    inReach = false;
    said = undefined;
    hear({ deviceId: "mini", contact: "gone" });
  };
  const back = () => {
    inReach = true;
    said = undefined;
    hear({ deviceId: "mini", contact: "in-reach" });
  };
  /** The link has nothing on its way, and the home's policy reached a computer in reach. */
  const settled = async () => {
    for (let turn = 0; asking > 0 || (inReach && said !== homeOff); turn += 1) {
      if (turn > 5_000) throw new Error("the home's policy never reached the computer");
      await new Promise((done) => setImmediate(done));
    }
  };

  let slow: Promise<unknown> | undefined;
  let ref = "g1:e1";
  const open = async () => {
    // Opening it anew is what a stop waits for.
    stopped = false;
    await command.run("computer.open", { app: "Notes", reason: "the task needs it" });
    const { outline } = await command.run("computer.snapshot", {});
    ref = /g\d+:e\d+/.exec(outline ?? "")?.[0] ?? ref;
  };
  const act = () => command.run("computer.act", { verb: "click", ref });
  const goOn = async () => {
    holding = false;
    go?.();
    go = undefined;
    await slow;
    slow = undefined;
  };
  const restart = async () => {
    if (inReach) drop();
    await work.close();
    await goOn();
    work = await start();
  };

  const happen = async (event: Event): Promise<boolean> => {
    switch (event) {
      case "the task opens the app":
        // A command behind a held one waits for it.
        if (slow) return false;
        await open();
        return true;
      case "the task acts":
        if (slow) return false;
        await act();
        return true;
      case "the task acts slowly": {
        if (slow) return false;
        holding = true;
        slow = act();
        const ended = slow.then(() => true);
        while (!go)
          if (await Promise.race([ended, new Promise((done) => setImmediate(done, false))])) {
            await goOn();
            return false;
          }
        return true;
      }
      case "the slow action goes on":
        if (!slow) return false;
        await goOn();
        return true;
      case "the home turns it off":
      case "the home turns it on": {
        const next = event === "the home turns it off";
        if (homeOff === next) return false;
        homeOff = next;
        homeChanged();
        return true;
      }
      case "this computer turns it off":
      case "this computer turns it on": {
        const next = event === "this computer turns it off";
        if (ownOff === next) return false;
        ownOff = next;
        for (const told of ownListeners) told();
        return true;
      }
      case "the home stops it":
        await fromHome.stop(TASK).catch(() => undefined);
        return true;
      case "the link drops":
        if (!inReach) return false;
        drop();
        return true;
      case "the link drops before the next answer":
        if (!inReach || losesAnswer) return false;
        losesAnswer = true;
        return true;
      case "the link comes back":
        if (inReach) return false;
        back();
        return true;
      case "the computer restarts":
        await restart();
        return true;
      case "the computer joins its home anew":
        grant += 1;
        word = undefined;
        await restart();
        return true;
    }
  };

  let did = true;
  for (const event of events) {
    did = await happen(event);
    await settled();
    // An end is an end: nothing of the tool runs on under either policy or after a stop.
    if ((ownOff || word || stopped) && !slow) {
      await vi.waitFor(
        () => {
          if (tool.sessions.some(({ over }) => !over)) throw new Error("the tool runs on");
        },
        { timeout: 2_000, interval: 1 },
      );
    }
  }
  if (slow) await goOn();
  // Whatever came before, the task tries once more, with and without opening the app.
  await act();
  await open();
  await act();
  await work.close();
  return wrong[0] ?? (did ? undefined : "nothing");
}

it(`holds in every order of up to ${BOUND} events, joined with the app open or before the home spoke`, async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const root = scratchDir("inf-work-computer-rule-");
  let orders: Event[][] = [[], ["the link comes back", "the task opens the app"]];
  let tried = 0;
  for (let length = 1; length <= BOUND; length += 1) {
    const next: Event[][] = [];
    for (const order of orders)
      for (const event of EVENTS) {
        const events = [...order, event];
        const found = await broken(root, events).catch((error: unknown) => String(error));
        // An event with nothing to act on leaves the order as it was without it.
        if (found === "nothing") continue;
        tried += 1;
        expect(found, events.join(", ")).toBeUndefined();
        next.push(events);
      }
    orders = next;
  }
  console.info(`${tried} orders, ${acted} actions`);
  // The rule is not kept by doing nothing.
  expect(acted).toBeGreaterThan(tried / 4);
}, 60_000);
