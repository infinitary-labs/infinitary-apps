import type { BatchChange } from "@shared/batches";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/batchesHarness";
import { allowanceResetOf, ForgeAllowanceSpent } from "../forge";

// Intent: outside request #3575. The minute's sweep reads an open batch's pull request where the
// project lives, so it stops with the watches once that host says no calls are left, and what it
// is refused stops them.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "inf/parser-dates",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};

it("tells the hold a refusal, and reads nothing on a sweep until it lifts", async () => {
  const until: number[] = [];
  const home = setup(undefined, {
    readsHold: {
      held: () => until.length > 0,
      refused: (_forge, caught) => {
        const at = allowanceResetOf(caught);
        if (at !== undefined) until.push(at);
      },
    },
  });
  home.approve(PARSER);
  await home.pass();
  home.host.duringPull = () => {
    throw new ForgeAllowanceSpent(60_000, "Bitbucket answered 429", "transient");
  };
  await home.batches.sweep();
  expect(until).toEqual([60_000]);

  let read = false;
  home.host.duringPull = () => {
    read = true;
  };
  await home.batches.sweep();
  expect(read).toBe(false);
  until.length = 0;
  await home.batches.sweep();
  expect(read).toBe(true);
});
