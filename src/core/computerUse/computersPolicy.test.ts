import { expect, it, vi } from "vitest";
import { DeviceOutOfReachError } from "../connection/connection";
import { CONTRACT_CHANGES } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";
import { sayComputerUsePolicy } from "./computersPolicy";

/** The home's connection with one computer, which answers or fails as a case says. */
function joined(changes: readonly string[] = CONTRACT_CHANGES.names) {
  const heard: boolean[] = [];
  let hear: Parameters<WorkDevices["onWorkDevice"]>[0] = () => undefined;
  let changed = () => {};
  const world = {
    off: false,
    heard,
    /** What the next order meets before its answer. */
    meets: async () => {},
    contact: (contact: "in-reach" | "gone") => hear({ deviceId: "mini", contact }),
    set: (off: boolean) => {
      world.off = off;
      changed();
    },
  };
  sayComputerUsePolicy({
    devices: {
      ask: async (_deviceId, channel, args) => {
        expect(channel).toBe("inf:computer-use:policy");
        await world.meets();
        heard.push((args as [{ disabled: boolean }])[0].disabled);
        return { ok: true };
      },
      onWorkDevice: (listener) => {
        hear = listener;
        return () => undefined;
      },
      version: () => ({ contract: "16.0.0", takesWork: true, changes: [...changes] }),
    },
    off: () => world.off,
    onPolicy: (listener) => {
      changed = listener;
    },
    retryMs: 1,
  });
  return world;
}

it("says the home's policy each time the computer comes into reach, and on each change", async () => {
  const world = joined();
  world.set(true);
  expect(world.heard).toEqual([]);
  world.contact("in-reach");
  await vi.waitFor(() => expect(world.heard).toEqual([true]));
  world.set(false);
  await vi.waitFor(() => expect(world.heard).toEqual([true, false]));
  world.contact("gone");
  world.set(true);
  world.contact("in-reach");
  await vi.waitFor(() => expect(world.heard).toEqual([true, false, true]));
});

it("says it again after a failure, as the policy stands by then", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const world = joined();
  let failures = 0;
  world.meets = async () => {
    failures += 1;
    // The first also meets a change; the second fails with nothing new to say.
    if (failures === 1) world.set(true);
    if (failures <= 2) throw new DeviceOutOfReachError();
  };
  world.contact("in-reach");
  await vi.waitFor(() => expect(world.heard).toEqual([true]));
});

it("sends a computer with an older Infinitary nothing", async () => {
  const world = joined([]);
  world.contact("in-reach");
  world.set(true);
  await new Promise((done) => setTimeout(done, 5));
  expect(world.heard).toEqual([]);
});
