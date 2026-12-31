import type { ProjectAccountOffer } from "@shared/repos";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * Settings -> Projects -> Add project, for a folder inside a project that
 * fixed an account (docs/subscriptions-tab.md, "A project's Account"): the
 * question comes before the save, each folder starts on its own proposal,
 * the keyboard answers it, and Escape closes only the question.
 */

const STUDIO = { key: "acct_b", name: "Claude Studio" };
const WORK = { key: "acct_a", name: "Claude Work" };
const FIRST = "/Users/sam/code/observatory/dome";
const SECOND = "/Users/sam/code/lighthouse/lamp";
const offers: Record<string, ProjectAccountOffer> = {
  [FIRST]: { proposed: { ...STUDIO, serves: true }, accounts: [WORK, STUDIO] },
  [SECOND]: { proposed: { ...WORK, serves: true }, accounts: [WORK, STUDIO] },
};

test("asks before saving, starts each folder on its own proposal, answers from the keyboard and lets Escape close only the question", async () => {
  const bridge = fakeBridge(freshHome());
  const picks = [FIRST, FIRST, SECOND];
  bridge.answer("inf:app:choose-folder", () => picks.shift() ?? null);
  bridge.answer("inf:projects:account-offer", (spec) =>
    spec.kind === "adopt" ? (offers[spec.path] ?? null) : null,
  );
  bridge.answer("inf:repos:setup", () => new Promise(() => {}));
  await openSize();
  await openWindow(bridge);
  await userEvent.click(page.getByRole("button", { name: "Settings", exact: true }));
  await userEvent.click(page.getByRole("tab", { name: "Projects", exact: true }));

  const add = await shown("[data-add-project]");
  const folder = await shown("[data-add-project-folder]");
  await userEvent.click(folder);

  const question = await shown("[data-add-project-account-ask]");
  const select = question.querySelector("select");
  expect(select?.value).toBe("acct_b");
  expect(document.activeElement).toBe(select);
  // Nothing is saved while the question is open.
  expect(bridge.requests<"inf:repos:setup">("inf:repos:setup")).toEqual([]);

  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-add-project-account-ask]")).toBeNull();
  // The window around it stays open, and the keyboard is back on Add folder.
  expect(document.querySelector("[data-add-project]")).toBe(add);
  expect(document.activeElement).toBe(folder);
  expect(bridge.requests<"inf:repos:setup">("inf:repos:setup")).toEqual([]);

  // Another folder is picked while the first question is still open: the question starts on that folder's own proposal.
  await userEvent.click(folder);
  const first = await shown("[data-add-project-account-ask]");
  expect(first.querySelector("select")?.value).toBe("acct_b");
  await userEvent.click(folder);
  await expect
    .poll(
      () =>
        document.querySelector<HTMLSelectElement>("[data-add-project-account-ask] select")?.value,
    )
    .toBe("acct_a");

  // Key presses alone answer it: Down twice from Claude Work reaches Any account, Tab goes to Add, Enter saves.
  const second = document.querySelector<HTMLSelectElement>("[data-add-project-account-ask] select");
  second?.focus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  expect(second?.value).toBe("");
  await userEvent.keyboard("{Tab}{Enter}");
  await expect
    .poll(() => bridge.requests<"inf:repos:setup">("inf:repos:setup").map(([spec]) => spec))
    .toEqual([{ kind: "adopt", path: SECOND, projectAccount: null }]);
});
