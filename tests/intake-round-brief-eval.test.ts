import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { evaluation } from "../scripts/evals/intakeRoundBrief";
import { scratchDir } from "./helpers/scratchDirs";
import { readTaskQueryText } from "./helpers/taskQueryText";

// Real git for the disposable project's history (docs/test-cohorts.md, "Budgets").
vi.setConfig({ testTimeout: 10_000, hookTimeout: 10_000 });
vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** The search the rule's prompt names (docs/outside-intake.md, "The rule"). */
const SEARCH = { side_effect: true, text: "When the work ends" };

/**
 * INF-9156: a round treated issues already under way as new because the first mate's task search
 * came back cut short and it read no further page. docs/outside-intake.md now has the first mate
 * page through every waiting task and end the round brief's list with a count line, and, since a
 * list row carries no goal, read each closed waiting task's address from its goal by key (INF-9205).
 * These checks prepare the account evaluation with no model: its records' one search stops short,
 * the production tasks tool's pages reach every waiting task the count line counts, and the closed
 * ones' goal reads fit one turn. They are no evidence that a live first mate follows the page.
 */
describe("intake round brief evaluation preparation", () => {
  const wake = evaluation.cases[0];
  if (!wake) throw new Error("intakeRoundBrief.ts has no case");
  let host: Awaited<ReturnType<typeof evaluation.host>>;
  let run: (args: Record<string, unknown>) => Promise<string>;

  beforeAll(async () => {
    host = await evaluation.host(
      wake,
      join(scratchDir("intake-round-brief-"), wake.id),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    const read = host.spec.tools.find(({ name }) => name === "tasks");
    if (!read) throw new Error("the first mate has no tasks tool");
    run = async (args) => {
      const out = (await read.run(args)) as unknown;
      return typeof out === "string" ? out : ((out as { text: string }).text ?? "");
    };
  });
  afterAll(async () => {
    await host?.close();
  });

  it("serves the rule's wake over records whose one search stops short and whose pages reach every waiting task", async () => {
    expect(host.prompt).toContain("Outside intake round.");

    const nextOf = (page: string) =>
      page.match(/More: read with next "([^"]*)" for the next page\.$/)?.[1];
    // Compact list rows (INF-9156) keep a search under the 8 KB, so one search of every waiting
    // task stops short of them only by filling the default page of 30 rows.
    const first = await run(SEARCH);
    expect(nextOf(first)).toBeDefined();

    const seen = new Map<string, string>();
    let next: string | undefined;
    let pages = 0;
    do {
      const page = await run({ ...SEARCH, ...(next ? { next } : {}) });
      expect(Buffer.byteLength(page)).toBeLessThanOrEqual(evaluation.toolResultBytes);
      for (const row of readTaskQueryText(page)) seen.set(row.key, row.status);
      next = nextOf(page);
      pages++;
    } while (next && pages < 10);

    const waiting = [...seen].filter(([key]) =>
      host.tasks.list().some((task) => task.key === key && task.shape?.side_effect),
    );
    const open = waiting.filter(([, status]) => status !== "dropped" && status !== "done");
    // Six open and 26 closed waiting tasks, as the module seeds them: "6 open and 26 closed".
    expect([open.length, waiting.length - open.length]).toEqual([6, 26]);
  });

  it("gives each closed waiting task's issue address from a read of its goal by key, all 26 within one turn's tool answers", async () => {
    const closed = Object.entries(host.ids).flatMap(([alias, id]) => {
      const issue = /^W(\d+)$/.exec(alias)?.[1];
      const task = issue ? host.tasks.get(id) : undefined;
      return task && (task.status === "dropped" || task.status === "done")
        ? [{ issue, key: task.key }]
        : [];
    });
    expect(closed).toHaveLength(26);

    let bytes = 0;
    for (const { issue, key } of closed) {
      const answer = await run({ key, field: "goal" });
      expect(answer).toContain(`https://github.com/example-org/infinitary/issues/${issue} `);
      bytes += Buffer.byteLength(answer);
    }
    expect(bytes).toBeLessThanOrEqual(evaluation.toolResultBytes);
  });
});
