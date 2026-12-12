import * as m from "@shared/i18n/messages.generated";
import type { PersonalExtensionView } from "@shared/personal/manifest";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Panels recovery row (issue #312): a broken personal panel offers
 * Use last working version from the keyboard, switches to Undo without dropping
 * focus, prevents duplicate requests while in flight, and reports save failure.
 */

const VERSION = "0123456789abcdef";

function tokyo(recovery?: { version: string; selected: boolean }): PersonalExtensionView {
  return {
    id: "tokyo",
    source: "yours",
    by: null,
    title: "Tokyo",
    placement: { x: "left", y: "top" },
    order: 0,
    size: "content",
    present: recovery?.selected === true,
    ownPresence: false,
    moves: false,
    running: false,
    reads: [],
    sql: [],
    panel: null,
    frame: recovery?.selected === true ? { version: recovery.version } : null,
    server: null,
    cardViews: [],
    cards: {},
    header: [],
    commands: [],
    error: recovery?.selected === true ? null : { stage: "panel", message: "missing ./city" },
    ...(recovery ? { recovery } : {}),
  };
}

const recoverySection = () => document.querySelector<HTMLElement>('[data-recovery="tokyo"]');
const recoveryButton = () =>
  document.querySelector<HTMLButtonElement>('[data-recovery="tokyo"] button');

test("Settings -> Panels recovers and undoes from keyboard, keeps focus while busy and reports failures", async () => {
  const home = subscribed(freshHome());
  const bridge = fakeBridge({
    ...home,
    "inf:plugins:personal:list": { extensions: [tokyo({ version: VERSION, selected: false })] },
  });

  const resolvers: ((value: boolean) => void)[] = [];
  let nextResult: "hold" | "true" | "false" | "reject" = "hold";
  bridge.answer("inf:plugins:recover", () => {
    if (nextResult === "hold") {
      return new Promise<boolean>((resolve) => {
        resolvers.push(resolve);
      });
    }
    if (nextResult === "reject") return Promise.reject(new Error("cache busy"));
    return nextResult === "true";
  });

  await openSize();
  await openWindow(bridge);

  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: m.panelSettingsPanels(), exact: true }));

  await expect.poll(recoverySection).not.toBeNull();
  expect(recoverySection()?.textContent).toContain(m.settingsPanelsRecovery());

  const button = recoveryButton();
  if (!button) throw new Error("missing recovery button");
  expect(button.textContent).toBe(m.settingsPanelsRecover());

  button.focus();
  expect(document.activeElement).toBe(button);

  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:plugins:recover"))
    .toEqual([["tokyo", VERSION, true]]);
  await expect.poll(() => recoveryButton()?.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);

  await userEvent.keyboard("{Enter}");
  expect(bridge.requests("inf:plugins:recover")).toHaveLength(1);

  resolvers.shift()?.(false);
  await expect.poll(() => recoverySection()?.textContent ?? "").toContain(m.settingsSaveFailed());
  await expect.poll(() => recoveryButton()?.getAttribute("aria-disabled")).toBeNull();

  nextResult = "true";
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:plugins:recover")).toHaveLength(2);
  bridge.push("inf:plugins:personal", {
    extensions: [tokyo({ version: VERSION, selected: true })],
  });
  await expect.poll(() => recoveryButton()?.textContent).toBe(m.settingsPanelsUndo());
  expect(recoverySection()?.textContent).toContain(m.settingsPanelsRecovered());
  expect(recoverySection()?.textContent).not.toContain(m.settingsSaveFailed());

  nextResult = "reject";
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:plugins:recover"))
    .toEqual([
      ["tokyo", VERSION, true],
      ["tokyo", VERSION, true],
      ["tokyo", VERSION, false],
    ]);
  await expect.poll(() => recoverySection()?.textContent ?? "").toContain(m.settingsSaveFailed());

  nextResult = "true";
  await userEvent.keyboard(" ");
  await expect.poll(() => bridge.requests("inf:plugins:recover")).toHaveLength(4);
  bridge.push("inf:plugins:personal", { extensions: [tokyo(undefined)] });
  await expect.poll(recoverySection).toBeNull();
});
