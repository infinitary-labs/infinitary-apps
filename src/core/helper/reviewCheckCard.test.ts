import { expect, it } from "vitest";
import { workRequests } from "@shared/work";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PlacedTasks } from "./placedTasks";
import { type TaskAsks, toolCallbacks } from "./toolCallbacks";

it("INA-3: a work computer sends all review checks only to a home that keeps them", async () => {
  const task = "review-sign-in";
  const tasks = new PlacedTasks(scratchDir("infinitary-review-check-card-"));
  const folders = tasks.ensure(task);
  const sent: Record<string, unknown>[] = [];
  const asks: TaskAsks = {
    task,
    call: async (_channel, fields) => {
      sent.push(fields as Record<string, unknown>);
      return { shown: true };
    },
    withDeadline: (_channel, run, signal) => run(signal ?? new AbortController().signal),
    log: () => {},
  };
  const card = {
    title: "Approve the sign-in checks?",
    body: "<p>The checks use your account.</p>",
    actions: [{ id: "approve", label: "Approve", default: true }],
    validationDecision: { request: "sign-in", action: "approve", checks: ["list-repositories"] },
  };
  const older = toolCallbacks(asks, folders, { tasks, homeChanges: () => [] });
  await expect(older.onCard?.(card)).rejects.toThrow("cannot bind several review checks");
  expect(sent).toEqual([]);
  const newer = toolCallbacks(asks, folders, {
    tasks,
    homeChanges: () => ["review-check-bindings"],
  });
  await newer.onCard?.(card);
  const request = workRequests["inf:work:card"].request.parse([{ task, ...sent.at(-1) }])[0];
  expect(request.card.validationDecision).toEqual(card.validationDecision);
});
