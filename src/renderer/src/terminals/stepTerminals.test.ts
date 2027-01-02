import type { CardAction } from "@shared/cards";
import { TERMINAL_HERE_OP, TERMINAL_STEP_OP } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import { drawnRuns, shownPress } from "./stepTerminals";

// docs/required-actions.md, "The card": the button that runs the step leads,
// and the card overlay, which draws no terminal, leads with one that works there.

const later: CardAction = { id: "later", label: "Not now" };
const terminal = (again: boolean): CardAction => ({
  id: "run-in-terminal",
  label: "Run in Terminal",
  variant: "secondary",
  effect: {
    kind: "host",
    op: TERMINAL_STEP_OP,
    arg: JSON.stringify({
      task: "task-1",
      generation: 1,
      on: ["this-mac"],
      ...(again ? { again } : {}),
    }),
  },
});
const here = (leads: boolean): CardAction => ({
  id: "run-here",
  label: "Run here",
  variant: leads ? "primary" : "secondary",
  ...(leads ? { default: true } : {}),
  effect: { kind: "host", op: TERMINAL_HERE_OP, arg: "{}" },
});

describe("the run buttons a page draws", () => {
  it("leads with Run in Terminal in the card overlay and leaves Run here out", () => {
    const actions = [later, terminal(false), here(true)];
    expect(drawnRuns(actions, false)).toBe(actions);
    expect(drawnRuns(actions, true)).toEqual([
      later,
      { ...terminal(false), variant: "primary", default: true },
    ]);
  });

  it("keeps one Run again, the one this page can use", () => {
    const actions = [later, terminal(true), here(false)];
    expect(drawnRuns(actions, false)).toEqual([later, here(false)]);
    expect(drawnRuns(actions, true)).toEqual([later, terminal(true)]);
  });

  it("leaves a card with one way to run, or none, as it is", () => {
    for (const actions of [[later], [later, here(true)], [later, terminal(false)]])
      for (const overlay of [true, false]) expect(drawnRuns(actions, overlay)).toBe(actions);
  });
});

// docs/terminals.md, "A step in its card": a Return runs only the command the person read.
describe("the command a prompt shows", () => {
  const press = (generation: number, command: string, folder?: string) => ({
    task: "task-1",
    generation,
    command,
    ...(folder ? { folder } : {}),
    computers: [{ id: "this-mac", name: "Studio" }],
  });
  const card = (now: ReturnType<typeof press>) => ({
    actions: [
      {
        ...here(true),
        effect: { kind: "host" as const, op: TERMINAL_HERE_OP, arg: JSON.stringify(now) },
      },
    ],
  });
  const open = { press: press(1, "echo old"), uncovered: true, focus: false };

  it("follows its card while the command stays, and keeps the one it showed once it is corrected", () => {
    expect(shownPress(card(press(2, "echo old")), open)).toEqual(press(2, "echo old"));
    expect(shownPress(card(press(2, "echo new")), open)).toBe(open.press);
    expect(shownPress(card(press(2, "echo old", "/tmp")), open)).toBe(open.press);
  });

  it("keeps the one it ran whatever its card says", () => {
    const run = { ...open, run: { id: "run-1", computer: "this-mac" } };
    expect(shownPress(card(press(2, "echo old")), run)).toBe(open.press);
  });
});
