/**
 * A program as the crew runs it (docs/programs.md; `CrewPrograms`). These
 * cases pin the behaviour no other test reaches: its ask() answered through
 * the one-question session, a part the host refuses to file, a drop
 * while a part is underway, and the program's cost limit card coming down
 * when its script ends. Each runs the script in the real program
 * process and reads the record, the first mate's wake and the answer.
 */

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DEFAULT_COST_LIMIT } from "@shared/costLimit";
import { describe, expect, it, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  intentOf,
  type SetupExtras,
  setup,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { costCardId } from "../orchestrator/costLimits";
import { forkChildProcess } from "../sql/forkChildProcess";
import { CostLimitStore } from "../storage/costLimitStore";
import { UsageStore } from "../storage/usageStore";

const PROGRAM_WAIT = { timeout: 20_000, interval: 25 };
const programProcess = forkChildProcess(
  fileURLToPath(new URL("../program/programProcess.ts", import.meta.url)),
);

async function running(script: string, extras: SetupExtras = {}) {
  const crewmate: FakeCrewmate = fakeCrewmate();
  const h = setup(crewmate, { ...extras, programProcess });
  const dir = scratchDir("infinitary-program-");
  execFileSync("git", ["-C", dir, "init", "--initial-branch=main"]);
  const { repo } = await h.repos.setup({ kind: "adopt", path: dir, name: "meterlab" });
  const program = h.supervisor.intake.plan({
    title: "Cap the meter's rendered results",
    intent: intentOf("Cap what the meter renders."),
    repoId: repo.id,
    startPolicy: "when-ready",
    shape: { program: { script, bound: 2 } },
  });
  h.supervisor.intake.graphChanged();
  return { ...h, crewmate, program };
}

describe("a program the crew runs", () => {
  it("answers ask() through the one-question session, checked against its schema, and with null when the app has none", async () => {
    const FILE = {
      type: "object",
      required: ["file"],
      properties: { file: { type: "string" } },
    };
    const script = `return await ask("Which file renders the meter?", ${JSON.stringify(FILE)});`;
    const asked: { caller: { purpose: string; taskId?: string }; text: string }[] = [];
    const h = await running(script, {
      answerJson: async (caller, _instruction, text) => {
        asked.push({ caller, text });
        return { text: '{"file":"src/meter.ts"}' };
      },
    });
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({ file: "src/meter.ts" });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.caller).toEqual({ purpose: "program-ask", taskId: h.program.id });
    expect(asked[0]?.text).toContain("Which file renders the meter?");
    expect(h.tasks.graph.children(h.program.id)).toEqual([]);

    const none = await running(`const answer = await ask("Which file?", null); return { answer };`);
    await vi.waitFor(
      () => expect(none.tasks.get(none.program.id)?.status).toBe("done"),
      PROGRAM_WAIT,
    );
    expect(none.tasks.latestResult(none.program.id)?.value).toEqual({ answer: null });
  });

  it("throws a part the host will not file into the script's await, filing nothing", async () => {
    const h = await running(`
      try {
        await task("Find where the meter renders.", { schema: { type: "array" } });
        return { filed: true };
      } catch (caught) {
        return { refused: caught.message };
      }
    `);
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("done"), PROGRAM_WAIT);
    // The refusal's words are owned by intake.git.test.ts; the script's await
    // only has to catch that schema refusal.
    expect(h.tasks.latestResult(h.program.id)?.value).toEqual({
      refused: expect.stringContaining("result_schema must have an object at its root"),
    });
    expect(h.tasks.graph.children(h.program.id)).toEqual([]);
  });

  it("stops at once on a drop while a part is underway, closing the part first and then the program", async () => {
    const h = await running(`return await task("Cap the meter.");`);
    const part = await vi.waitFor(() => {
      const found = h.tasks.graph.children(h.program.id)[0];
      if (found?.status !== "active" || !h.crewmate.promptCalls.length)
        throw new Error("the part has not started");
      return found;
    }, PROGRAM_WAIT);

    expect(h.supervisor.intake.dropTask(h.program.key, { reason: "changed course" })).toBe(
      `Dropping ${h.program.key} "Cap the meter's rendered results": its program stopped, and its started part ${part.key} close first, their work saved.`,
    );
    await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe("dropped"), PROGRAM_WAIT);
    expect(h.tasks.get(part.id)).toMatchObject({ status: "dropped", closedReason: "superseded" });
    expect(h.tasks.get(h.program.id)?.closedReason).toBe("cancelled");
    // The script never finished: the first mate hears no program end.
    expect(h.ops.join("\n")).not.toContain(`the program on task ${h.program.key}`);
  });

  // Issue 526: a program's cost limit card stayed up after its script
  // ended, and every button refused because its task was closed.
  it.each([
    {
      end: "fails",
      script: `await ask("Which file?", FILE); throw new Error("the meter file is gone");`,
      status: "dropped",
    },
    { end: "returns", script: `return await ask("Which file?", FILE);`, status: "done" },
  ])(
    "takes its cost limit card down when its script $end and it closes",
    async ({ script, status }) => {
      let usage: UsageStore | undefined;
      let answer: (text: string) => void = () => {};
      let asking = false;
      const asked = new Promise<string>((resolve) => {
        answer = resolve;
      });
      const h = await running(
        `const FILE = { type: "object", properties: { file: { type: "string" } } }; ${script}`,
        {
          answerJson: async () => {
            asking = true;
            return { text: await asked };
          },
          costLimits: (db) => {
            usage = new UsageStore(db);
            return { store: new CostLimitStore(db), appLimit: () => DEFAULT_COST_LIMIT };
          },
        },
      );
      await vi.waitFor(() => expect(asking).toBe(true), PROGRAM_WAIT);
      // $51.50 passes the app's default $50 limit, held while the script waits on its ask.
      usage?.record({
        taskId: h.program.id,
        usage: { input: 90_000, output: 3_000, cost: 51.5 },
        at: Date.now(),
      });
      h.supervisor.costLimits.recorded(h.program.id);
      await vi.waitFor(
        () => expect(h.cards().map((card) => card.id)).toContain(costCardId(h.program.id)),
        PROGRAM_WAIT,
      );

      answer('{"file":"src/meter.ts"}');
      await vi.waitFor(() => expect(h.tasks.get(h.program.id)?.status).toBe(status), PROGRAM_WAIT);
      await vi.waitFor(
        () => expect(h.cards().map((card) => card.id)).not.toContain(costCardId(h.program.id)),
        PROGRAM_WAIT,
      );
    },
    30_000,
  );
});
