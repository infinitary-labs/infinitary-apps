import { join } from "node:path";
import { decode } from "@toon-format/toon";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { runTaskAxiCli } from "../axi/cli";
import { computerAllowsFor } from "./allows";
import { computerAxi } from "./computerCommands";
import { MacComputerConnection } from "./computerConnection";
import type { ComputerConnection } from "./types";

/**
 * `infinitary-computer-axi`'s table and its gate: the app is a positional of
 * every command, a refusal prints the refusal's words with exit 1, and no
 * app is driven until this task holds an allow for it.
 */

const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
});

function connection(answer: Record<string, unknown> = { ok: true }) {
  const calls: { command: string; op: string; input: Record<string, unknown> }[] = [];
  const computer: ComputerConnection = {
    call: async (command, op, input) => {
      calls.push({ command, op, input });
      return { kind: "answer", answer: { text: JSON.stringify(answer), data: answer } };
    },
  };
  return { calls, computer };
}

async function run(argv: string[], computer: ComputerConnection) {
  process.exitCode = 0;
  let stdout = "";
  await runTaskAxiCli(
    computerAxi("1.0.0", async () => computer),
    argv,
    {
      write: (chunk) => {
        stdout += chunk;
      },
    },
  );
  return { stdout, exitCode: process.exitCode ?? 0 };
}

describe("infinitary-computer-axi's commands", () => {
  it("names the app as a positional of each command", async () => {
    const lists = connection({ ok: true, controls: [] });
    await run(["list", "Notes"], lists.computer);
    expect(lists.calls).toEqual([
      { command: "list", op: "computer.list", input: { app: "Notes" } },
    ]);

    const clicks = connection({ ok: true });
    await run(["click", "Notes", "c2"], clicks.computer);
    expect(clicks.calls).toEqual([
      { command: "click", op: "computer.click", input: { app: "Notes", ref: "c2" } },
    ]);

    const sets = connection({ ok: true, verified: true });
    await run(["set-value", "Notes", "c3", "two words"], sets.computer);
    expect(sets.calls).toEqual([
      {
        command: "set-value",
        op: "computer.set-value",
        input: { app: "Notes", ref: "c3", value: "two words" },
      },
    ]);
  });

  it("answers a refusal as an error with exit 1 and never a success", async () => {
    const refused: ComputerConnection = {
      call: async () => ({
        kind: "answer",
        answer: { text: "ref c2 is stale", refused: "refused" },
      }),
    };
    const { stdout, exitCode } = await run(["click", "Notes", "c2"], refused);
    expect(exitCode).toBe(1);
    expect(stdout).toContain("ref c2 is stale");
    expect(stdout).not.toContain('"ok"');
  });

  it("says where it stands in the order of reach on every answer", async () => {
    const { stdout } = await run(["list", "Notes"], connection({ ok: true }).computer);
    expect(decode(stdout) as Record<string, unknown>).toMatchObject({
      help: expect.arrayContaining([
        "Prefer a shell, files or an integration, then the task browser, then this command.",
      ]),
    });
  });
});

describe("the per-app allow", () => {
  it("refuses an app this task has no allow for, and asks once", async () => {
    const crewmatesDir = scratchDir("computer-allows-");
    const asked: string[] = [];
    const connection = new MacComputerConnection({
      taskId: "t1",
      paths: { crewmatesDir },
      ask: (taskId, app) => asked.push(`${taskId}/${app}`),
      asking: () => false,
    });
    const answer = await connection.call("list", "computer.list", { app: "Notes" });
    expect(answer.kind === "answer" && answer.answer.refused).toBe("allow");
    expect(asked).toEqual(["t1/Notes"]);
  });

  it("drives the app after the captain's yes", async () => {
    const crewmatesDir = scratchDir("computer-allows-");
    computerAllowsFor({ crewmatesDir }).allow("t1", "Notes");
    const connection = new MacComputerConnection({
      taskId: "t1",
      paths: { crewmatesDir },
      ask: () => {
        throw new Error("nothing is asked once the app is allowed");
      },
      asking: () => false,
    });
    // The driver answers what the Mac says; only the gate is under test here.
    const answer = await connection.call("list", "computer.list", { app: "Notes" });
    expect(answer.kind === "answer" && answer.answer.refused).toBeUndefined();
  });

  it.for([
    { app: "Infinitary", refused: "refused" },
    { app: "Terminal", refused: "refused" },
    { app: "System Settings", refused: "refused" },
    { app: "Safari", refused: "website" },
  ])("refuses $app before any allow, naming what passes", async ({ app, refused }) => {
    const crewmatesDir = scratchDir("computer-allows-");
    const asked: string[] = [];
    const connection = new MacComputerConnection({
      taskId: "t1",
      paths: { crewmatesDir },
      ask: (_taskId, name) => asked.push(name),
      asking: () => false,
    });
    computerAllowsFor({ crewmatesDir }).allow("t1", app);
    const answer = await connection.call("list", "computer.list", { app });
    expect(answer.kind === "answer" && answer.answer.refused).toBe(refused);
    expect(asked).toEqual([]);
    if (refused === "website")
      expect(answer.kind === "answer" && answer.answer.text).toContain("infinitary-browser-axi");
  });
});
