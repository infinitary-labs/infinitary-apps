import { expect, test, vi } from "vitest";
import { find, openFollowing, sharedTurns } from "./callTurnLine";

/** The maintainers' review of issue 3512's fix: the list is read "only while the call's row or the Settings row is on screen". */
test("the computer's microphones are read only while a call's row shows their list", async () => {
  const read = vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue([]);
  const changed = () => navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
  const bridge = await openFollowing();
  changed();
  expect(read).not.toHaveBeenCalled();

  bridge.push("inf:call:shared", sharedTurns());
  await expect.poll(() => find("[data-call-row]")).not.toBeNull();
  await expect.poll(() => read.mock.calls.length).toBe(1);
  changed();
  expect(read).toHaveBeenCalledTimes(2);

  bridge.push("inf:call:shared", null);
  await expect.poll(() => find("[data-call-row]")).toBeNull();
  changed();
  expect(read).toHaveBeenCalledTimes(2);
});
