import type { CaptainAction, RequiredAction } from "@shared/requiredActions";
import { TERMINAL_STEP_OP } from "@shared/terminalStep";
import { describe, expect, it } from "vitest";
import {
  REQUIRED_ACTION_TERMINAL,
  REQUIRED_ACTION_TERMINAL_FILL,
  requiredActionCard,
} from "./requiredActionCard";

// The #399 plan (docs/required-actions.md, "A step that runs in your
// terminal"): a step's card draws its command whole in mono with Copy, the
// computers where Run in Terminal opens it, its folder and version, and the
// button carries the step's task, generation and computers.

const COMMAND = "cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' && echo <done>";
const VERSION = "0123456789abcdef0123456789abcdef01234567";

function step(completion: RequiredAction["completion"]): CaptainAction {
  return {
    requirements: [
      {
        source: "source-1",
        offer: "offer-1",
        action: {
          id: "rebuild",
          target: "this Mac",
          title: "Rebuild this Mac's system",
          consequence: "Until then this Mac keeps its old system.",
          instructions: ["Press Run in Terminal and then Return."],
          criterion: "darwin-rebuild exits with status 0.",
          prerequisites: [],
          completion,
          terminal: {
            command: COMMAND,
            on: ["this-mac", "dev-1"],
            folder: "/Users/sam/nix-config",
            version: VERSION,
          },
        },
      },
    ],
    generation: 3,
    state: "ready",
    cardId: "card-rebuild",
    presentedGeneration: 3,
    activatedAt: 1,
  };
}

const NAMES: Record<string, string> = { "this-mac": "Studio", "dev-1": "Build box" };

function card(completion: RequiredAction["completion"]) {
  return requiredActionCard("task-1", step(completion), 10, {
    filedFrom: () => "INF-1",
    computerName: (id) => NAMES[id] ?? id,
  });
}

describe("a terminal step's card", () => {
  it("draws the command whole in mono, escaped, with Copy, where to press, its folder and version", () => {
    const { body } = card({ kind: "terminal" });
    expect(body).toContain(
      `<pre class="inf-mono">cd ~/nix-config\nsudo darwin-rebuild switch --flake '.#my-mac' &amp;&amp; echo &lt;done&gt;</pre>`,
    );
    expect(body).toMatch(/<button type="button" data-inf-copy [^>]*>Copy<\/button>/);
    expect(body).toContain("Press Run in Terminal in Infinitary's window on Studio, Build box.");
    expect(body).toContain("In the folder /Users/sam/nix-config");
    expect(body).toContain(`At version ${VERSION}, with nothing uncommitted`);
    expect(body).toContain("The step completes when the command exits with status 0.");
    expect(body).not.toContain("Your confirmation runs nothing.");
  });

  it("makes Run in Terminal the default of a step its exit completes, with no confirmation", () => {
    const { actions } = card({ kind: "terminal" });
    const run = actions.find((action) => action.id === REQUIRED_ACTION_TERMINAL);
    expect(run).toMatchObject({ label: "Run in Terminal", default: true, variant: "primary" });
    expect(run?.effect).toEqual({
      kind: "host",
      op: TERMINAL_STEP_OP,
      arg: JSON.stringify({ task: "task-1", generation: 3, on: ["this-mac", "dev-1"] }),
    });
    expect(actions.map((action) => action.id)).toEqual([
      "defer",
      "failed",
      REQUIRED_ACTION_TERMINAL,
    ]);
  });

  it("keeps the confirmation of a step the captain confirms by hand, Run in Terminal beside it", () => {
    const { actions } = card({ kind: "manual", label: "I rebuilt it" });
    expect(actions.map((action) => [action.id, action.default === true])).toEqual([
      ["defer", false],
      ["failed", false],
      [REQUIRED_ACTION_TERMINAL, false],
      ["confirm", true],
    ]);
  });
});

// The captain's ask: a button on the card that opens iTerm and fills in the
// command (docs/required-actions.md, "Fill in iTerm"), shown for the step's
// computers that are Macs able to fill it in, never as the default.
describe("Fill in iTerm on a terminal step's card", () => {
  const filling = (fills: string[]) =>
    requiredActionCard("task-1", step({ kind: "terminal" }), 10, {
      filedFrom: () => "INF-1",
      computerName: (id) => NAMES[id] ?? id,
      computerFills: (id) => fills.includes(id),
    });

  it("offers Fill in iTerm beside Run in Terminal for the step's Macs that fill it in", () => {
    const { actions, body } = filling(["dev-1"]);
    const fill = actions.find((action) => action.id === REQUIRED_ACTION_TERMINAL_FILL);
    expect(fill).toMatchObject({ label: "Fill in iTerm", variant: "secondary" });
    expect(fill?.default).toBeUndefined();
    expect(fill?.effect).toEqual({
      kind: "host",
      op: TERMINAL_STEP_OP,
      arg: JSON.stringify({ task: "task-1", generation: 3, on: ["dev-1"], fill: true }),
    });
    expect(actions.map((action) => action.id)).toEqual([
      "defer",
      "failed",
      REQUIRED_ACTION_TERMINAL,
      REQUIRED_ACTION_TERMINAL_FILL,
    ]);
    expect(body).toContain(
      "Press Fill in iTerm in Infinitary's window on Build box to put this command at an iTerm prompt there without running it. It runs only when you press Return in iTerm.",
    );
  });

  it("offers no Fill in iTerm when none of the step's computers fills it in", () => {
    const { actions, body } = filling([]);
    expect(actions.map((action) => action.id)).not.toContain(REQUIRED_ACTION_TERMINAL_FILL);
    expect(body).not.toContain("Fill in iTerm");
  });
});
