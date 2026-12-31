import { describe, expect, it } from "vitest";
import { type AccountHeldNews, AccountHolds, type AccountHoldsHost } from "./idleAccountHolds";

const resetsAt = 1_800_000_000_000;

// Reported: a Claude account hold that waits to scope a refused model read to
// every task on the account as if that task's model alone needed usage credits.
describe("AccountHolds.heldBy", () => {
  it("names no model for an account hold that still waits to scope one", () => {
    const host = {
      tasks: new Map(),
      serveability: {
        cutOff: () => ({ class: "no_headroom", since: 1, resetsAt, model: "claude-fable-5-2" }),
      },
    } as unknown as AccountHoldsHost;
    const held = new AccountHolds(host).heldBy({ id: "task-1", accountId: "acct_claude" });
    expect(held).toEqual({
      account: "acct_claude",
      cutOff: { class: "no_headroom", since: 1, resetsAt },
    });
  });
});

// Maintainer review of the first version: a hold still waiting for its reading
// must not raise the run-out card or wake the first mate; the plan's own hold does.
describe("AccountHolds.checkCutOffs", () => {
  const news = (waiting: boolean) => {
    const heard: AccountHeldNews[] = [];
    const host = {
      now: () => 5,
      tasks: {
        listActive: () => [{ id: "task-1", kind: "work", title: "t", accountId: "acct_claude" }],
        get: () => ({ model: "anthropic-claude/claude-fable-5-2" }),
      },
      inbox: { woken: () => false, wokenNames: () => [] },
      accountHeld: (item: AccountHeldNews) => heard.push(item),
      recordSort: () => {},
      notifyOp: () => {},
      deliverLane: () => {},
      serveability: {
        cutOff: () => ({
          class: "no_headroom",
          since: 1,
          resetsAt,
          ...(waiting ? { model: "claude-fable-5-2" } : {}),
        }),
        providerName: () => "Claude",
      },
    } as unknown as AccountHoldsHost;
    new AccountHolds(host).checkCutOffs();
    return heard;
  };

  it("says nothing while the hold waits to scope a model", () => {
    expect(news(true)).toEqual([]);
  });

  it("announces the same hold once the reading dropped the model", () => {
    expect(news(false)).toHaveLength(1);
  });
});
