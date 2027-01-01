import type { Card } from "@shared/cards";
import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

/**
 * The buttons on the list's fold that bring cards put aside back (the ask for a
 * visible way back beside the keyboard shortcut), from the keyboard: one card
 * at a time and all at once. They follow the project focus as it moves
 * (docs/project-focus.md, "Put every card aside or bring them back follows the
 * focus"): going from one project to another changes no card, yet the fold then
 * names the other project's cards, the ones Bring all back returns. A task that
 * changes project does the same with no card or layout moving.
 */

const WAITING = ["Pick the release window", "Compare the two launch plans"];
const APP = { repoId: "repo-app", name: "harbor-app", key: "APP" };
const WEB = { repoId: "repo-web", name: "harbor-site", key: "WEB" };
const ASIDE = [
  "The tide chart loads twice as fast",
  "The pricing page is ready",
  "The new footer is ready",
] as const;
const ABOUT = [
  { task: "Speed up the tide chart", title: ASIDE[0], repoId: APP.repoId },
  { task: "Refresh the pricing page", title: ASIDE[1], repoId: WEB.repoId },
  { task: "Rebuild the footer", title: ASIDE[2], repoId: WEB.repoId },
];

const part = (selector: string) => document.querySelector<HTMLElement>(selector);
const list = () => document.querySelector<HTMLElement>("[data-card-list-resting]");
const titles = () =>
  [...(list()?.querySelectorAll('[role="option"] [data-list-row-title]') ?? [])].map(
    (title) => title.textContent,
  );
const litTitle = () =>
  list()?.querySelector('[role="option"][aria-selected="true"] [data-list-row-title]')?.textContent;

/** What holds the keyboard, by its words and, for a row's button, the card it names. */
function focused(): string {
  const at = document.activeElement;
  const about = document.getElementById(at?.getAttribute("aria-describedby") ?? "")?.textContent;
  const words = at?.getAttribute("aria-label") ?? at?.textContent ?? "";
  return about ? `${words}: ${about}` : words;
}

const foldCount = () => part("[data-card-list-aside] button[aria-expanded]")?.textContent;

async function focusOn({ key, name }: typeof APP): Promise<void> {
  for (const selector of ["[data-project-focus-pill]", `[data-project-focus-option="${key}"]`]) {
    await expect.poll(() => part(selector)).not.toBeNull();
    await userEvent.click(page.elementLocator(part(selector) as HTMLElement));
  }
  await expect.poll(() => part("[data-pf-focused]")?.textContent).toContain(name);
}

test("cards put aside come back one at a time and all at once from buttons the keyboard reaches", async () => {
  const seeded = subscribed(
    await seededHome({ projects: [APP, WEB], waiting: WAITING, aside: ABOUT }),
  );
  const prefs = seeded["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const home = {
    ...seeded,
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, cardView: "list" as const },
    },
  };
  const bridge = fakeBridge(home);
  let cards = home["inf:cards:list"] as Card[];
  bridge.answer("inf:cards:list", () => cards);
  bridge.answer("inf:cards:seen-update", { ok: true });
  bridge.answer("inf:settings:layout:set", (layout) => layout);
  bridge.answer("inf:cards:minimize", (id, minimized) => {
    cards = cards.map((card) => {
      if (card.id !== id) return card;
      const { minimized: _was, ...rest } = card;
      return (minimized ? { ...rest, minimized: true } : rest) as Card;
    });
    setTimeout(() => bridge.push("inf:cards", cards));
    return { ok: true };
  });
  await openSize();
  await openWindow(bridge);
  await expect.poll(titles).toEqual(WAITING);

  // Section: Tab from the rows reaches the fold, then Bring all back, then each card's own button.
  list()?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
  await userEvent.keyboard("{Tab}");
  expect(focused()).toBe("3 put aside");
  await userEvent.keyboard("{Enter}{Tab}");
  expect(focused()).toBe("Bring all back");
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.poll(focused).toBe(`Bring back: ${ASIDE[2]}`);

  // Section: it brings that card back among the rows, the list and its lit row staying, and the next button takes the keyboard.
  await userEvent.keyboard("{Enter}");
  await expect.poll(titles).toEqual([...WAITING, ASIDE[2]]);
  expect(litTitle()).toBe(WAITING[0]);
  expect(focused()).toBe(`Bring back: ${ASIDE[1]}`);

  // Section: Bring all back empties the fold, and the rows take the keyboard.
  await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
  expect(focused()).toBe("Bring all back");
  await userEvent.keyboard("{Enter}");
  await expect.poll(titles).toEqual([...WAITING, ...ASIDE]);
  expect(document.activeElement?.getAttribute("role")).toBe("listbox");
  expect(list()?.querySelector("[data-card-list-aside]")).toBeNull();

  // Section: another project in focus changes no card, yet the fold then counts that project's own.
  cards = cards.map((card) => (card.taskId ? { ...card, minimized: true } : card));
  bridge.push("inf:cards", cards);
  await expect.poll(foldCount).toBe("3 put aside");
  await focusOn(APP);
  await expect.poll(foldCount).toBe("1 put aside");
  await focusOn(WEB);
  await expect.poll(foldCount).toBe("2 put aside");

  // Section: a task moved to the other project leaves the fold, by the task board's push alone, and comes back with it.
  const board = home["inf:tasks:board"] as InvokeResponse<"inf:tasks:board">;
  const moveFooter = (seq: number, to: typeof APP) =>
    bridge.push("inf:tasks", {
      ...board,
      seq: board.seq + seq,
      tasks: board.tasks.map((task) =>
        task.title === ABOUT[2]?.task ? { ...task, projectId: `proj-${to.repoId}` } : task,
      ),
    });
  moveFooter(1, APP);
  await expect.poll(foldCount).toBe("1 put aside");
  moveFooter(2, WEB);
  await expect.poll(foldCount).toBe("2 put aside");

  // Section: Bring all back returns the cards the fold counts, and leaves the other project's aside.
  part("[data-card-list-bring-all-back]")?.focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => cards.filter((card) => card.minimized).map((card) => card.title))
    .toEqual([ASIDE[0]]);
  await expect.poll(foldCount).toBeUndefined();

  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
