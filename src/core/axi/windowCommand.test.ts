import { afterEach, describe, expect, it } from "vitest";
import { type CaptainConnection, captainAxi } from "./captainCommands";
import { runTaskAxiCli } from "./cli";

/**
 * `infinitary-axi window`, the captain's way to move the window by name
 * (the approved plan for moving the app by voice): `run <id>` answers "ran"
 * or the window's words for why not, and `commands` lists what it takes.
 */
const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
});

function connection(answers: Record<string, unknown>) {
  const asked: { channel: string; args: unknown[] }[] = [];
  const open = {
    call: async (_command: string, _op: string, input: { channel: string; args: unknown[] }) => {
      asked.push(input);
      return { kind: "answer", answer: { data: { value: answers[input.channel] } } };
    },
  } as unknown as CaptainConnection;
  return { open, asked };
}

async function run(open: CaptainConnection, argv: string[]) {
  process.exitCode = 0;
  let text = "";
  await runTaskAxiCli(await captainAxi("0.0.0", async () => open), argv, {
    write: (chunk) => {
      text += chunk;
    },
  });
  return { text, exitCode: process.exitCode };
}

describe("infinitary-axi window", () => {
  it("run asks the window's own request with the id and answers ran", async () => {
    const { open, asked } = connection({ "inf:window:run": { ran: true, message: "ran" } });
    const out = await run(open, ["window", "run", "settings.open"]);
    expect(out.exitCode).toBe(0);
    expect(out.text).toContain("result: ran");
    expect(asked).toEqual([{ channel: "inf:window:run", args: ["settings.open"] }]);
  });

  it("run says the refusal's own words and exits 1 when the window did not run it", async () => {
    const words =
      "cards.choice-1 presses or closes a card's button. Press a card's button with card act.";
    const { open } = connection({ "inf:window:run": { ran: false, message: words } });
    const out = await run(open, ["window", "run", "cards.choice-1"]);
    expect(out.exitCode).toBe(1);
    expect(out.text).toContain(words);
  });

  it("run without an id is malformed and sends nothing", async () => {
    const { open, asked } = connection({});
    const out = await run(open, ["window", "run"]);
    expect(out.exitCode).toBe(2);
    expect(asked).toEqual([]);
  });

  it("commands lists each command with its panel and whether it can run now", async () => {
    const { open } = connection({
      "inf:window:commands": {
        commands: [
          { id: "settings.open", label: "Open Settings" },
          { id: "panel:tasks:next", label: "Next task", panel: "Tasks", refusal: "No tasks yet." },
        ],
      },
    });
    const out = await run(open, ["window", "commands", "--json"]);
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.text).commands).toEqual([
      { id: "settings.open", label: "Open Settings", panel: "", now: "ready" },
      { id: "panel:tasks:next", label: "Next task", panel: "Tasks", now: "No tasks yet." },
    ]);
  });
});
