import * as m from "@shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { find, openFollowing, sharedTurns } from "./callTurnLine";

/**
 * Issue 3512's "I can choose a microphone", in the call's row beside the
 * words the row already carried: the list never cuts how to speak again, nor
 * that no microphone is connected.
 */

const LONG = "MacBook Pro Microphone (Built-in, beamforming, left and right)";

test("the row's words show whole beside the list of microphones, which gives way", async () => {
  vi.spyOn(navigator.mediaDevices, "enumerateDevices").mockResolvedValue(
    [
      { deviceId: "default", groupId: "a", label: `Default - ${LONG}` },
      { deviceId: "built-in", groupId: "a", label: LONG },
      { deviceId: "headset", groupId: "b", label: "USB Headset" },
    ].map((one) => ({ ...one, kind: "audioinput", toJSON: () => one })),
  );
  const bridge = await openFollowing((one) =>
    one.answer("inf:settings:dictation:get", { enabled: true, key: "AltRight" }),
  );
  // The narrowest the app's window goes (src/main/mainWindow.ts).
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);

  const shows = async (over: { muted?: boolean; micLost?: boolean }, said: string) => {
    bridge.push("inf:call:shared", { ...sharedTurns(), ...over });
    await expect.poll(() => find("[data-call-row] [data-call-words]")?.textContent).toContain(said);
    // The microphones are read once the row shows, so their list joins it a moment later.
    await expect.poll(() => find("[data-call-row] select")).not.toBeNull();
    const words = find("[data-call-row] [data-call-words]");
    const list = find("[data-call-row] select");
    if (!words || !list) throw new Error("The row drew no words or no list of microphones");
    expect(list.clientWidth).toBeGreaterThan(40);
    // Unrounded: a cut of a small part of a pixel already hides whole letters behind an ellipsis.
    const beside = words.getBoundingClientRect().width;
    list.style.display = "none";
    const alone = words.getBoundingClientRect().width;
    list.style.display = "";
    expect(beside).toBe(alone);
    const row = find("[data-call-row]")?.getBoundingClientRect();
    const mute = find("[data-call-row] button:last-of-type")?.getBoundingClientRect();
    expect(mute?.right).toBeLessThanOrEqual((row?.right ?? 0) + 1);
  };
  await shows({ muted: true }, "opens the microphone");
  await shows({ muted: true, micLost: true }, m.uiCallMicLost());
});
