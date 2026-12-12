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
 * focus, prevents duplicate requests while in flight, reports save failure, and
 * moves focus to the next recovery button or panel row when Undo removes a row.
 */

const VERSION = "0123456789abcdef";
const OTHER_VERSION = "fedcba9876543210";

function panelView(
  id: string,
  title: string,
  recovery?: { version: string; selected: boolean },
): PersonalExtensionView {
  return {
    id,
    source: "yours",
    by: null,
    title,
    placement: { x: "left", y: "top" },
    order: id === "tokyo" ? 0 : 1,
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

const recoverySection = (id: string) =>
  document.querySelector<HTMLElement>(`[data-recovery="${id}"]`);
const recoveryButton = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-recovery="${id}"] button`);

test("Settings -> Panels recovers and undoes from keyboard, keeps focus while busy and restores focus on unmount", async () => {
  const home = subscribed(freshHome());
  const bridge = fakeBridge({
    ...home,
    "inf:plugins:personal:list": {
      extensions: [
        panelView("tokyo", "Tokyo", { version: VERSION, selected: false }),
        panelView("london", "London", { version: OTHER_VERSION, selected: true }),
      ],
    },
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

  await expect.poll(() => recoverySection("tokyo")).not.toBeNull();
  expect(recoverySection("tokyo")?.textContent).toContain(m.settingsPanelsRecovery());

  const button = recoveryButton("tokyo");
  if (!button) throw new Error("missing recovery button");
  expect(button.textContent).toBe(m.settingsPanelsRecover());

  button.focus();
  expect(document.activeElement).toBe(button);

  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:plugins:recover"))
    .toEqual([["tokyo", VERSION, true]]);
  await expect.poll(() => recoveryButton("tokyo")?.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(button);

  await userEvent.keyboard("{Enter}");
  expect(bridge.requests("inf:plugins:recover")).toHaveLength(1);

  resolvers.shift()?.(false);
  await expect
    .poll(() => recoverySection("tokyo")?.textContent ?? "")
    .toContain(m.settingsSaveFailed());
  await expect.poll(() => recoveryButton("tokyo")?.getAttribute("aria-disabled")).toBeNull();

  nextResult = "true";
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:plugins:recover")).toHaveLength(2);
  bridge.push("inf:plugins:personal", {
    extensions: [
      panelView("tokyo", "Tokyo", { version: VERSION, selected: true }),
      panelView("london", "London", { version: OTHER_VERSION, selected: true }),
    ],
  });
  await expect.poll(() => recoveryButton("tokyo")?.textContent).toBe(m.settingsPanelsUndo());
  expect(recoverySection("tokyo")?.textContent).toContain(m.settingsPanelsRecovered());
  expect(recoverySection("tokyo")?.textContent).not.toContain(m.settingsSaveFailed());

  nextResult = "reject";
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => bridge.requests("inf:plugins:recover"))
    .toEqual([
      ["tokyo", VERSION, true],
      ["tokyo", VERSION, true],
      ["tokyo", VERSION, false],
    ]);
  await expect
    .poll(() => recoverySection("tokyo")?.textContent ?? "")
    .toContain(m.settingsSaveFailed());

  nextResult = "true";
  await userEvent.keyboard(" ");
  await expect.poll(() => bridge.requests("inf:plugins:recover")).toHaveLength(4);
  bridge.push("inf:plugins:personal", {
    extensions: [
      panelView("tokyo", "Tokyo", undefined),
      panelView("london", "London", { version: OTHER_VERSION, selected: true }),
    ],
  });
  await expect.poll(() => recoverySection("tokyo")).toBeNull();
  await expect.poll(() => document.activeElement).toBe(recoveryButton("london"));

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => bridge.requests("inf:plugins:recover")).toHaveLength(5);
  bridge.push("inf:plugins:personal", {
    extensions: [panelView("tokyo", "Tokyo", undefined), panelView("london", "London", undefined)],
  });
  await expect.poll(() => recoverySection("london")).toBeNull();
  await expect
    .poll(() => document.activeElement)
    .toBe(document.querySelector('[data-panels-row="london"]'));
});
