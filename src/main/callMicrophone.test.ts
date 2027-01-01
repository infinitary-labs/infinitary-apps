import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { CallMicrophoneStore } from "./callMicrophone";

/**
 * Issue 3512's "I can choose a microphone", and the maintainers' review of
 * its fix: the pick is kept "in a file in this computer's app data, written
 * by the main process and pushed to every page".
 */

const BUILT_IN = { id: "a071", label: "Built-in Microphone" };
const HEADSET = { id: "3f9c", label: "USB Headset" };

it("keeps the last pick across a restart, and the computer's input once it is picked again", async () => {
  const path = join(scratchDir("call-microphone"), "call-microphone.json");
  expect(await new CallMicrophoneStore(path).current()).toBeNull();
  const store = new CallMicrophoneStore(path);
  await Promise.all([store.pick(BUILT_IN), store.pick(HEADSET)]);
  expect(await new CallMicrophoneStore(path).current()).toEqual(HEADSET);
  await new CallMicrophoneStore(path).pick(null);
  expect(await new CallMicrophoneStore(path).current()).toBeNull();
});

it("holds to a pick made before the file was read", async () => {
  const path = join(scratchDir("call-microphone"), "call-microphone.json");
  writeFileSync(path, JSON.stringify(BUILT_IN));
  const store = new CallMicrophoneStore(path);
  const picked = store.pick(HEADSET);
  expect(await store.current()).toEqual(HEADSET);
  await picked;
});

it("tells every page each pick", async () => {
  const store = new CallMicrophoneStore(join(scratchDir("call-microphone"), "pick.json"));
  const told: unknown[] = [];
  store.subscribe((choice) => told.push(choice));
  await store.pick(HEADSET);
  await store.pick(null);
  expect(told).toEqual([HEADSET, null]);
});

it("reads a file it cannot understand as the computer's input", async () => {
  const path = join(scratchDir("call-microphone"), "call-microphone.json");
  for (const text of ["{ not json", '{"id":""}']) {
    writeFileSync(path, text);
    expect(await new CallMicrophoneStore(path).current(), text).toBeNull();
  }
});
