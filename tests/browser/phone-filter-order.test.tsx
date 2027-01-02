import type { ThisMac } from "@shared/devices";
import * as m from "@shared/i18n/messages.generated";
import { IN_BROWSER_ATTRIBUTE, PLATFORM_ATTRIBUTE } from "@shared/platform";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  allBut,
  centre,
  drawn,
  focused,
  heard,
  offered,
  openBoard,
  order,
  part,
  pressAsAProjectLeaves,
  pressAt,
  saved,
  waiting,
} from "./projectOrder";

// Issue #889, whose maintainer asks that a project does not move while someone
// is about to press it, on the phone layout a paired browser
// draws (docs/browser-door.md, "On a phone's screen").

test("a paired phone's browser keeps Filter's rows still while the board changes, and those no longer offered off", async () => {
  document.documentElement.setAttribute(PLATFORM_ATTRIBUTE, "darwin");
  document.documentElement.setAttribute(IN_BROWSER_ATTRIBUTE, "");
  const paired: ThisMac = {
    role: "view",
    name: "Studio Mac",
    address: "localhost:47624",
    joinedAt: 0,
    contact: "in-reach",
    readOnly: null,
    heardAt: 1,
    caughtUp: 0,
  };
  await page.viewport(393, 852);
  const { push } = await openBoard((bridge) => bridge.answer("inf:devices:this-mac", paired));
  const openFilter = async () => {
    await userEvent.click(page.getByRole("button", { name: m.phoneFilterTitle() }));
    const sheet = page.getByRole("dialog", { name: m.phoneFilterTitle(), exact: true });
    await expect.element(sheet).toBeVisible();
    await Promise.all(document.getAnimations().map((a) => a.finished));
  };

  push(["WEB"]);
  await expect.poll(waiting).toBe(1);
  await openFilter();
  expect(order().slice(0, 2)).toEqual(["all", heard()?.projects.find((p) => p.key === "WEB")?.id]);
  const before = drawn();
  const row = (name: string) => {
    const id = heard()?.projects.find((project) => project.key === name)?.id;
    return `[data-phone-project="${id}"]`;
  };
  const [harbour, lighthouse] = [row("HAR"), row("LIG")];
  const pointer = centre(lighthouse);

  const pressed = pressAsAProjectLeaves(harbour);
  push(["TID", "DOC"], ["HAR"]);
  expect(await pressed).toBe(true);
  await expect.poll(waiting).toBe(2);
  expect(drawn()).toEqual(before);
  await expect.element(part(harbour)).toHaveAttribute("aria-disabled", "true");
  await pressAt(centre(harbour));
  expect(saved()).toBeNull();

  push([], allBut("LIG"));
  await expect.element(part(lighthouse)).toHaveAttribute("aria-disabled", "true");
  await pressAt(pointer);
  expect(saved()).toBeNull();
  expect(drawn()).toEqual(before);

  push(["TID", "DOC"], ["HAR"]);
  await expect.element(part(lighthouse)).not.toHaveAttribute("aria-disabled");
  await pressAt(pointer);
  await expect.poll(focused).toBe(lighthouse.split('"')[1]);

  await openFilter();
  const names = [...document.querySelectorAll("[data-phone-project] .phone-row-words > span")];
  expect(names.slice(1, 4).map((name) => name.textContent)).toEqual([
    "tide-tables",
    "dock-roster",
    "lighthouse",
  ]);

  // Grown wide, the window draws the desktop's layout, and one project is left before it is narrow again.
  await page.viewport(1280, 852);
  await expect.poll(() => document.querySelector("[data-phone-project]")).toBeNull();
  push([], allBut("LIG"));
  await expect.poll(offered).toBe(1);
  await page.viewport(393, 852);
  await expect.poll(() => document.querySelector("#phone-page-home")).not.toBeNull();
  expect(document.querySelector("[data-phone-project]")).toBeNull();
});
