import type { WindowRunAnswer } from "@shared/windowRun";
import { expect, test } from "vitest";
import { fakeBridge } from "./bridge";
import { freshHome, subscribed } from "./freshHome";
import { messageBox } from "./prompt";
import { openSize, openWindow } from "./window";

/**
 * Moving the window by name from outside it, as the captain asked for
 * `infinitary-axi window run <id>`: the shell page answers each ask the main
 * process sends as command search would, running a command that navigates or
 * shows, refusing one that closes a card or edits, and listing what it takes.
 */

const screenLabel = () =>
  document.querySelector("[data-screen-label]")?.getAttribute("data-screen-label");

test("a window command asked from outside runs, a close is refused, and the list holds only what runs", async () => {
  const bridge = fakeBridge(subscribed(freshHome()));
  bridge.answer("inf:keyboard:run-answer", { ok: true });
  bridge.answer("inf:keyboard:run", { ok: true });
  await openSize();
  await openWindow(bridge);
  await expect.poll(() => messageBox()?.disabled).toBe(false);

  const answered = async (id: string): Promise<WindowRunAnswer> => {
    await expect
      .poll(() => bridge.requests("inf:keyboard:run-answer").filter(([got]) => got === id).length)
      .toBe(1);
    return bridge
      .requests("inf:keyboard:run-answer")
      .find(([got]) => got === id)?.[1] as WindowRunAnswer;
  };

  // Section: Settings opens, as the Settings command's own key would.
  bridge.push("inf:keyboard:run-asked", {
    id: "open",
    ask: { kind: "run", command: "settings.open" },
  });
  expect(await answered("open")).toEqual({ ran: true, message: "ran" });
  await expect.poll(screenLabel).toBe("Settings");

  // Section: a card's button is a close, which no command from outside presses.
  bridge.push("inf:keyboard:run-asked", {
    id: "close",
    ask: { kind: "run", command: "cards.choice-1" },
  });
  const refused = (await answered("close")) as { ran: boolean; message: string };
  expect(refused.ran).toBe(false);
  expect(refused.message).toContain("card act");
  expect(bridge.requests("inf:cards:act")).toEqual([]);

  // Section: a name that is no window command.
  bridge.push("inf:keyboard:run-asked", {
    id: "nope",
    ask: { kind: "run", command: "nothing.here" },
  });
  expect(((await answered("nope")) as { ran: boolean }).ran).toBe(false);

  // Section: a focus move runs in the page, and a command only the main
  // process runs is asked of it by its id, as command search asks.
  bridge.push("inf:keyboard:run-asked", {
    id: "message",
    ask: { kind: "run", command: "focus.main-message" },
  });
  expect(await answered("message")).toEqual({ ran: true, message: "ran" });
  await expect.poll(() => document.activeElement === messageBox()).toBe(true);
  bridge.push("inf:keyboard:run-asked", {
    id: "larger",
    ask: { kind: "run", command: "size.larger" },
  });
  expect(await answered("larger")).toEqual({ ran: true, message: "ran" });
  expect(bridge.requests("inf:keyboard:run")).toEqual([["size.larger"]]);

  // Section: the list holds what runs, each with why not now, and no close.
  bridge.push("inf:keyboard:run-asked", { id: "list", ask: { kind: "list" } });
  const { commands } = (await answered("list")) as { commands: { id: string; refusal?: string }[] };
  const ids = commands.map((row) => row.id);
  expect(ids).toContain("settings.open");
  expect(ids).not.toContain("cards.choice-1");
  expect(ids).not.toContain("commands.search");
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
