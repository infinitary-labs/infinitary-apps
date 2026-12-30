import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { projectFocus } from "../../src/renderer/src/app/projectFocus";
import {
  centre,
  drawn,
  focused,
  heard,
  offered,
  openBoard,
  order,
  PROJECTS,
  part,
  pressAsAProjectLeaves,
  pressAt,
  saved,
  waiting,
} from "./projectOrder";
import { openSize } from "./window";

// Issue #889 asks for the busy projects first, and its maintainer that a pill
// does not move while someone is about to press it.

const rowOpen = () => expect.poll(() => document.querySelector('[data-project-focus="open"]'));

/** Once the row's own motion has ended. */
async function atRest(): Promise<void> {
  const root = document.querySelector("[data-project-focus]");
  await Promise.all((root?.getAnimations({ subtree: true }) ?? []).map((a) => a.finished));
}

async function openRow(): Promise<void> {
  await userEvent.click(part("[data-project-focus-pill]"));
  await rowOpen().not.toBeNull();
  await userEvent.click(part("[data-project-focus-more]"));
  await expect.poll(() => document.querySelector("[data-project-focus-menu]")).not.toBeNull();
  await atRest();
}

test("an open row keeps every pill still while the board changes, and the next opening shows the new order", async () => {
  await openSize();
  const { bridge, push } = await openBoard();

  push(["WEB"]);
  await expect.poll(waiting).toBe(1);
  await openRow();
  expect(order().slice(0, 4)).toEqual(["all", "WEB", "HAR", "TID"]);
  const before = drawn();
  const harbour = centre('[data-project-focus-option="HAR"]');
  await userEvent.hover(part('[data-project-focus-option="HAR"]'));

  // One of the two is in the row and one behind +N.
  push(["TID", "DOC"]);
  await expect.poll(waiting).toBe(2);
  expect(drawn()).toEqual(before);

  await pressAt(harbour);
  await expect
    .poll(() => document.querySelector("[data-project-focus-pill]")?.textContent)
    .toContain("harbour-map");

  await openRow();
  expect(order().slice(0, 5)).toEqual(["all", "TID", "DOC", "HAR", "LIG"]);

  const inRow = () =>
    [...document.querySelectorAll("[data-project-focus-row] [data-project-focus-option]")]
      .map((pill) => pill.ariaLabel)
      .join("\n");
  const opened = inRow();
  const folding = new Set<string>();
  projectFocus.setOpen(false);
  push(["WEB"]);
  while (document.querySelector("[data-project-focus-row]")) {
    if (waiting() === 1) folding.add(inRow());
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  expect([...folding]).toEqual([opened]);

  projectFocus.pick(null);
  const pill = () => document.querySelector("[data-project-focus-pill]")?.textContent;
  await expect.poll(pill).not.toContain("harbour-map");
  await openRow();
  expect(order()[1]).toBe("WEB");

  projectFocus.setOpen(false);
  await expect.poll(() => document.querySelector('[data-project-focus="closing"]')).not.toBeNull();
  push(["DOC"]);
  await expect.poll(() => heard()?.projects[0]?.key).toBe("DOC");
  // Still folding: the row never left the bar before it opened again.
  expect(document.querySelector("[data-project-focus-row]")).not.toBeNull();
  projectFocus.setOpen(true);
  await rowOpen().not.toBeNull();
  expect(order().slice(0, 3)).toEqual(["all", "DOC", "HAR"]);

  projectFocus.setOpen(false);
  await expect.poll(() => document.querySelector("[data-project-focus-row]")).toBeNull();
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
  push(
    [],
    PROJECTS.map(({ key }) => key).filter((key) => key !== "TID"),
  );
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
  push(
    [],
    PROJECTS.map(({ key }) => key).filter((key) => key !== "TID"),
  );
  await expect.poll(offered).toBe(1);
  await userEvent.keyboard("{Escape}{Escape}");
  await expect.poll(() => document.querySelector("[data-project-focus]")).toBeNull();
  projectFocus.askOpen();
  expect(projectFocus.state().open).toBe(false);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
