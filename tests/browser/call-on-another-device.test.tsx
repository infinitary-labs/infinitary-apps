import * as m from "@shared/i18n/messages.generated";
import type { CallNow } from "@shared/liveVoice";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { deferred } from "../helpers/deferred";
import type { FakeBridge } from "./bridge";
import { find, openFollowing } from "./callTurnLine";

/**
 * From the outside report that a call left on at a computer nobody was at
 * showed on no other device and could be ended from none
 * (docs/live-voice/a-call-on-another-device.md): this window names the device
 * a call is on wherever its own call would show, and ends it there. The first
 * mate's computer is the bridge, which tells what it holds as `Calls` does.
 */

const STUDIO: CallNow = { call: { callId: "call-studio", device: "Studio" } };
const OVER: CallNow = { call: null, ended: { callId: "call-studio", reason: "hung-up" } };
const words = m.uiCallOtherDevice({ device: "Studio" });

const row = () => find('[data-other-call="row"]');
const chip = () => find('[data-other-call="chip"]');
const start = () => find("[data-call-start]");
const field = () => page.getByRole("textbox", { name: m.uiVoiceTaskPrompt() });
const endIn = (where: Element | null) =>
  where?.querySelector<HTMLElement>("[data-call-end]") as HTMLElement;

/** The window over a home that takes an end and says so only when the test does. */
const open = () =>
  openFollowing((bridge: FakeBridge) => {
    bridge.answer("inf:call:end", { ok: true });
    bridge.answer("inf:call:start", { started: false, reason: "busy" });
  });

test("a call on another device shows with the device's name, in the message box and over Settings, and ends from either and from the call's key", async () => {
  const bridge = await open();

  bridge.push("inf:call:now", STUDIO);
  await expect.poll(() => row()?.textContent).toBe(words);
  expect(start()).toBeNull();
  expect(chip()).toBeNull();

  // Ended here, it still shows as on until the first mate's computer says it is over.
  endIn(row()).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:call:end")).toEqual([["call-studio"]]);
  expect(row()).not.toBeNull();
  bridge.push("inf:call:now", OVER);
  await expect.poll(row).toBeNull();
  await expect.element(field()).toHaveFocus();
  expect(start()).not.toBeNull();

  // Settings covers the message box, so the top bar says it.
  await userEvent.click(page.getByRole("button", { name: m.shellTopBarSettings() }));
  await expect.poll(() => find("[data-settings-tabs]")).not.toBeNull();
  bridge.push("inf:call:now", { call: { callId: "call-phone" } });
  await expect.poll(() => chip()?.textContent).toBe(m.uiCallOtherDeviceUnnamed());
  await userEvent.click(endIn(chip()));
  await expect.poll(() => bridge.requests("inf:call:end").at(-1)).toEqual(["call-phone"]);
  // The menu's key reaches the window as a command.
  bridge.push("inf:keyboard:command", { command: "call.toggle" });
  await expect.poll(() => bridge.requests("inf:call:end")).toHaveLength(3);
  expect(bridge.requests("inf:call:start")).toHaveLength(0);
});

/**
 * From "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay": End reads as
 * working from the press while the first mate's computer has not answered
 * (primitives/predicted-changes.md), and a refused one says why.
 */
test("End on another device's call reads as working until it is answered, and says why it was not made", async () => {
  const answer = deferred<{ ok: true }>();
  const bridge = await openFollowing((bridge) =>
    bridge.answer("inf:call:end", () => answer.promise),
  );
  bridge.push("inf:call:now", STUDIO);
  await expect.poll(() => row()?.textContent).toBe(words);

  await userEvent.click(endIn(row()));
  await expect.poll(() => row()?.textContent).toBe(m.uiButtonPending());
  expect(endIn(row()).getAttribute("aria-busy")).toBe("true");
  // A second press while the first is out asks for nothing more.
  endIn(row()).click();
  expect(bridge.requests("inf:call:end")).toEqual([["call-studio"]]);

  answer.reject(new Error("Studio's call could not be ended."));
  await expect.poll(() => row()?.textContent).toBe("Studio's call could not be ended.");
  expect(endIn(row()).getAttribute("aria-busy")).not.toBe("true");
});
