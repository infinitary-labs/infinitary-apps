import { decode } from "@toon-format/toon";
import { afterEach, describe, expect, it } from "vitest";
import { SECRETS_CHECK_WORDS } from "../secrets/commandWords";
import { runTaskAxiCli } from "./cli";
import { type SecretsOp, secretsAxi } from "./secretsCommands";

const originalExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = originalExitCode;
});

const cost = JSON.stringify({
  type: "object",
  required: ["cost_usd", "period_start"],
  properties: {
    cost_usd: { type: "number", minimum: 0, maximum: 1000000, multipleOf: 0.01 },
    period_start: { type: "string", format: "date" },
  },
});
const text = JSON.stringify({
  type: "object",
  required: ["note"],
  properties: { note: { type: "string" } },
});

async function run(args: string[]) {
  const sent: { op: SecretsOp; input: unknown }[] = [];
  const tool = secretsAxi("1.0.0", async () => ({
    call: async (_command: string, op: SecretsOp, input: unknown) => {
      sent.push({ op, input });
      return { kind: "answer" as const, answer: {} };
    },
  }));
  process.exitCode = 0;
  let out = "";
  await runTaskAxiCli(tool, args, {
    write: (chunk) => {
      out += chunk;
    },
  });
  return { sent, out, exitCode: process.exitCode };
}

const env = '{"SERVICE_TOKEN":"s1"}';

// Intent: INA-6's approved plan, part 1: --result names number or date fields on check and
// inject; a field set Secrets does not take is refused before anything reaches the home.
describe("the Secrets command's --result flag", () => {
  it("sends the named fields with check and inject", async () => {
    const checked = await run(["check", "--env", env, "--result", cost, "--", "/bin/sh"]);
    expect(checked.sent).toMatchObject([
      { op: "secrets.check", input: { result: JSON.parse(cost) } },
    ]);
    const injected = await run([
      "inject",
      "--env",
      env,
      "--result",
      cost,
      "--reason",
      "Spend",
      "--id",
      "u-1",
      "--",
      "/bin/sh",
    ]);
    expect(injected.sent).toMatchObject([
      { op: "secrets.inject", input: { id: "u-1", result: JSON.parse(cost) } },
    ]);
  });

  it("names the problem result on check, and refuses inject, for a set it does not take", async () => {
    const checked = await run(["check", "--env", env, "--result", text, "--", "/bin/sh"]);
    expect(checked.sent).toEqual([]);
    expect(decode(checked.out)).toEqual({
      check: { problem: "result" },
      help: SECRETS_CHECK_WORDS.problem.result,
    });
    const twice = cost.replace('"maximum":1000000', '"maximum":1000000,"maximum":5');
    for (const result of [text, twice]) {
      const injected = await run([
        "inject",
        "--env",
        env,
        "--result",
        result,
        "--reason",
        "Spend",
        "--id",
        "u-1",
        "--",
        "/bin/sh",
      ]);
      expect(injected.sent).toEqual([]);
      expect(injected.exitCode).toBe(2);
    }
  });
});
