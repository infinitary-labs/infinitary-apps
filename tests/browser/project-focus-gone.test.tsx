import * as m from "@shared/i18n/messages.generated";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { projectFocus } from "../../src/renderer/src/app/projectFocus";
import { useShellStore } from "../../src/renderer/src/app/store";
import {
  allBut,
  centre,
  drawn,
  focused,
  offered,
  openBoard,
  openRow,
  part,
  pressAsAProjectLeaves,
  pressAt,
  saved,
  waiting,
} from "./projectOrder";
import { openSize } from "./window";

// Issue #889, whose maintainer asks that a pill does not move while someone is
// about to press it: a project that goes keeps its place in the open row.

test("an open row keeps a project the focus can no longer hold in place and off, and stays with one left", async () => {
  await openSize();
  // Before the board is read no project is known to be one the focus can hold.
  expect(projectFocus.pick("proj-repo-tid")).toBe(false);
  expect(saved()).toBeNull();
  const { bridge, push } = await openBoard();
  const pill = () => document.querySelector("[data-project-focus-pill]")?.textContent;

  push(["WEB"]);
  await expect.poll(waiting).toBe(1);
  await openRow();
  const all = drawn();
  const inMenu = document.querySelector<HTMLElement>(
    "[data-project-focus-menu] [data-project-focus-option]",
  )?.dataset.projectFocusOption;
  if (!inMenu) throw new Error("The +N menu lists no project");

  const har = '[data-project-focus-option="HAR"]';
  const pressed = pressAsAProjectLeaves(har);
  push(["WEB"], ["HAR", inMenu]);
  expect(await pressed).toBe(true);
  for (const choice of [har, `[data-project-focus-option="${inMenu}"]`]) {
    await expect.element(part(choice)).toHaveAttribute("aria-disabled", "true");
    await pressAt(centre(choice));
  }
  expect(saved()).toBeNull();
  expect(drawn()).toEqual(all);

  const last = '[data-project-focus-option="TID"]';
  push([], allBut("TID"));
  await expect.poll(offered).toBe(1);
  await expect.element(part(last)).toHaveAttribute("aria-disabled", "true");
  await pressAt(centre(last));
  expect(saved()).toBeNull();
  expect(drawn()).toEqual(all);

  push(["WEB"], ["HAR"]);
  await expect.element(part(last)).not.toHaveAttribute("aria-disabled");
  await pressAt(centre(last));
  await expect.poll(focused).not.toBeNull();

  // Folded with one project left, the control goes and no command brings it back.
  await expect.poll(pill).toContain("tide-tables");
  projectFocus.pick(null);
  await expect.poll(pill).not.toContain("tide-tables");
  await openRow();
  push([], allBut("TID"));
  await expect.poll(offered).toBe(1);
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.poll(() => document.querySelector("[data-project-focus]")).toBeNull();
  projectFocus.askOpen();
  expect(projectFocus.state().open).toBe(false);

  push(["WEB"]);
  await expect.poll(pill).toContain(m.shellProjectAll());
  await openRow();
  useShellStore.getState().setView("settings");
  await expect.poll(() => document.querySelector("[data-project-focus]")).toBeNull();
  push([], allBut("TID"));
  await expect.poll(offered).toBe(1);
  useShellStore.getState().setView("home");
  await expect.poll(() => projectFocus.state().open).toBe(false);
  expect(document.querySelector("[data-project-focus]")).toBeNull();
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
