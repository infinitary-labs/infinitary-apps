import { describe, expect, it, vi } from "vitest";
import type { Forge, ForgeChange, ForgePull } from "../forge";
import type { ReviewerAccess } from "../forge/forge";
import type { ChangeChecks } from "./changeChecks";
import type { ChangeContext } from "./changeContext";
import { ReviewMenu } from "./reviewMenu";

// Intent: the captain's "dropdown ... suggest who is most likely to be fitting"
// (INA-86 part 1): the host keeps only people who may approve, never the
// author, and its last item marks a draft ready once, then asks the picks.

const change: ForgeChange = {
  number: 42,
  url: "https://github.com/acme/web/pull/42",
  headSha: "a".repeat(40),
  draft: true,
} as ForgeChange;

const seen = { head: change.headSha, draft: true };

const openPull = (extra: Partial<ForgePull> = {}): ForgePull =>
  ({
    number: 42,
    state: "open",
    merged: false,
    headSha: change.headSha,
    base: "main",
    branch: "inf/fix-login",
    title: "fix(login): keep the session",
    author: { id: "11", handle: "alice" },
    readiness: "draft",
    ...extra,
  }) as ForgePull;

function setup(
  access: Record<string, ReviewerAccess>,
  first = openPull(),
  draft = true,
  capable = true,
) {
  const calls: string[] = [];
  let pull = first;
  // What happens on the host while a press is in flight.
  const hooks: {
    access?: () => void;
    ready?: (patch: (extra: Partial<ForgePull>) => void) => void;
    failAsk?: boolean;
    /** Runs right after the host accepts the request. */
    afterAsk?: (patch: (extra: Partial<ForgePull>) => void) => void;
    /** The ready step answers like GitHub does for a pull request that was already ready. */
    readyAnswersNoFlag?: boolean;
    /** Pull reads after this many fail. */
    failReadAfter?: number;
    reads?: number;
  } = {};
  const patch = (extra: Partial<ForgePull>) => {
    pull = { ...pull, ...extra };
  };
  const forge = {
    place: "GitHub",
    label: () => "#42",
    changeFor: async () => ({ ...change, draft }),
    pull: async () => {
      hooks.reads = (hooks.reads ?? 0) + 1;
      if (hooks.failReadAfter !== undefined && hooks.reads > hooks.failReadAfter)
        throw new Error("host unreachable");
      return pull;
    },
    reviewerAccess: async (logins: string[]) => {
      hooks.access?.();
      return Object.fromEntries(logins.map((login) => [login, access[login] ?? "unknown"]));
    },
    markReady: async (_c: ForgeChange, beforeSend: () => void) => {
      beforeSend();
      calls.push("ready");
      pull = { ...pull, readiness: "clean" };
      hooks.ready?.(patch);
      return hooks.readyAnswersNoFlag
        ? { ...change, draft: undefined }
        : { ...change, draft: false };
    },
    requestReviewers: async (_c: ForgeChange, logins: string[], beforeSend: () => void) => {
      beforeSend();
      if (hooks.failAsk) throw new Error("GitHub said no");
      calls.push(`ask ${logins.join(",")}`);
      pull = { ...pull, requested: [...(pull.requested ?? []), ...logins] };
      const listed = pull.requested ?? [];
      hooks.afterAsk?.(patch);
      return listed;
    },
  } as unknown as Forge;
  if (!capable) Object.assign(forge, { requestReviewers: undefined, reviewerAccess: undefined });
  let record: Record<string, unknown> = { delivery: { prNumber: 42 } };
  const tasks = {
    get: () => record,
    note: vi.fn(),
    delivery: {
      recordChangeEvidence: (_id: string, patch: Record<string, unknown>) => {
        record = { delivery: { ...(record.delivery as object), ...patch } };
      },
    },
  };
  const context = {
    options: { tasks },
    locate: () => ({ forge, branch: "inf/fix-login" }),
    now: () => 1,
  } as unknown as ChangeContext;
  const checks = { observeReview: vi.fn() } as unknown as ChangeChecks;
  return { menu: new ReviewMenu(context, checks), calls, tasks, checks, hooks, patch };
}

describe("ReviewMenu", () => {
  it("keeps only people who may approve and never the pull request's author", async () => {
    const { menu } = setup({ bob: "able", carol: "cannot", alice: "able" });
    const { kept, told } = await menu.suggest("t", [
      { login: "alice", why: "wrote the login code" },
      { login: "bob", why: "owns sessions" },
      { login: "carol", why: "knows the API" },
    ]);
    expect(kept.map((entry) => entry.login)).toEqual(["bob"]);
    expect(told.join(" ")).toContain("@alice opened this pull request");
    expect(told.join(" ")).toContain("@carol cannot approve");
  });

  it("marks the draft ready once, then asks only the people not yet asked", async () => {
    const { menu, calls, checks } = setup(
      { bob: "able", dave: "able" },
      openPull({ requested: ["dave"] }),
    );
    const result = await menu.request("t", 42, ["bob", "dave"], seen);
    expect(calls).toEqual(["ready", "ask bob"]);
    expect(result.requested).toEqual(["bob"]);
    expect(checks.observeReview).toHaveBeenCalled();
  });

  it("refuses a typed handle that cannot approve and sends nothing on a ready pull request", async () => {
    const { menu, calls } = setup({ eve: "cannot" }, openPull({ readiness: "clean" }), false);
    const result = await menu.request("t", 42, ["eve"], seen);
    expect(calls).toEqual([]);
    expect(result.requested).toEqual([]);
    expect(result.refusal).toContain("@eve");
  });

  it("sends nothing, not even the ready step, when no pick can be asked", async () => {
    const { menu, calls, tasks } = setup({ eve: "cannot" }, openPull({ requested: ["dave"] }));
    const result = await menu.request("t", 42, ["eve", "dave", "alice"], seen);
    expect(calls).toEqual([]);
    expect(result.requested).toEqual([]);
    expect(result.refusal).toContain("@eve");
    expect(tasks.note).not.toHaveBeenCalled();
  });

  it("sends nothing when the card stopped being the offer before the write", async () => {
    const { menu, calls } = setup({ bob: "able" });
    const result = await menu.request("t", 42, ["bob"], seen, () => false);
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("behind its pull request");
  });

  // Intent: the press is consent for the menu the captain saw (INA-89: the exact displayed offer and head).
  it("asks no one for a menu read at another head of the pull request", async () => {
    const { menu, calls } = setup({ bob: "able" });
    const result = await menu.request("t", 42, ["bob"], { head: "b".repeat(40), draft: true });
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("behind its pull request");
  });

  it("writes nothing when the offer is replaced while the access check is in flight", async () => {
    const { menu, calls, hooks } = setup({ bob: "able" });
    let offer = true;
    hooks.access = () => {
      offer = false;
    };
    const result = await menu.request("t", 42, ["bob"], seen, () => offer);
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("behind its pull request");
  });

  it("writes nothing when the pull request moves to a new head while the access check is in flight", async () => {
    const { menu, calls, hooks, patch } = setup({ bob: "able" });
    hooks.access = () => patch({ headSha: "c".repeat(40) });
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("behind its pull request");
  });

  it("asks only the people the ready step did not already ask, and counts those it did", async () => {
    const { menu, calls, hooks } = setup({ bob: "able", dave: "able" });
    hooks.ready = (patch) => patch({ requested: ["bob"] });
    const result = await menu.request("t", 42, ["bob", "dave"], seen);
    expect(calls).toEqual(["ready", "ask dave"]);
    expect(result.requested).toEqual(["bob", "dave"]);
    expect(result.ready).toBe(true);
  });

  it("ends with the ready step alone when the ready step already asked every pick", async () => {
    const { menu, calls, hooks, tasks } = setup({ bob: "able" });
    hooks.ready = (patch) => patch({ requested: ["bob"] });
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual(["ready"]);
    expect(result).toEqual({ requested: ["bob"], ready: true });
    expect(tasks.note).toHaveBeenCalledOnce();
  });

  it("keeps a draft made ready when the asking then fails, and says so", async () => {
    const { menu, calls, hooks } = setup({ bob: "able" });
    hooks.failAsk = true;
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual(["ready"]);
    expect(result.requested).toEqual([]);
    expect(result.ready).toBe(true);
    expect(result.refusal).toContain("ready for review");
    expect(result.refusal).toContain("GitHub said no");
  });

  // INA-89: the press consents to the effect it displayed, so a ready pull request returned to draft is not marked ready by it.
  it("sends nothing when a pull request shown as ready is a draft again at the same head", async () => {
    const { menu, calls } = setup({ bob: "able" });
    const result = await menu.request("t", 42, ["bob"], { head: change.headSha, draft: false });
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("behind its pull request");
  });

  it("writes nothing when every pick was asked by someone else since the menu was read", async () => {
    const { menu, calls, hooks, patch } = setup(
      { bob: "able" },
      openPull({ readiness: "clean" }),
      false,
    );
    hooks.access = () => patch({ requested: ["bob"] });
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual([]);
    expect(result.refusal).toContain("already asked");
  });

  it("takes a ready step answered without a draft flag as ready", async () => {
    const { menu, calls, hooks } = setup({ bob: "able" });
    hooks.readyAnswersNoFlag = true;
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual(["ready", "ask bob"]);
    expect(result.ready).toBe(true);
  });

  it("keeps the people the host confirmed asking when the reread then fails", async () => {
    const { menu, hooks, tasks } = setup({ bob: "able" }, openPull({ readiness: "clean" }), false);
    hooks.failReadAfter = 2;
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(result.requested).toEqual(["bob"]);
    expect(result.uncertain).toBe(true);
    expect(tasks.note).toHaveBeenCalledOnce();
  });

  it("credits only the pressed version: a head that moved during the press leaves the rest uncertain", async () => {
    const { menu, hooks, tasks } = setup(
      { bob: "able", dave: "able" },
      openPull({ readiness: "clean" }),
      false,
    );
    hooks.afterAsk = (patch) =>
      patch({ headSha: "d".repeat(40), requested: ["bob", "dave", "erin"] });
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(result.requested).toEqual(["bob"]);
    expect(result.uncertain).toBe(true);
    const kept = tasks.get() as { delivery: { reviewMenu: { requested: { head: string } } } };
    expect(kept.delivery.reviewMenu.requested.head).toBe(change.headSha);
  });

  it("calls the outcome uncertain when the host cannot be read back after a write", async () => {
    const { menu, hooks } = setup({ bob: "able" }, openPull({ readiness: "clean" }), false);
    hooks.failAsk = true;
    hooks.failReadAfter = 2;
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(result.uncertain).toBe(true);
    expect(result.requested).toEqual([]);
  });

  // The captain: "not only draft but normal pull request as well" - a non-draft pull request only asks, with no ready step.
  it("asks the picks on a normal non-draft pull request with no ready step, reporting only those the host lists as asked", async () => {
    const { menu, calls } = setup(
      { bob: "able" },
      openPull({ requested: ["dave"], readiness: "clean" }),
      false,
    );
    const result = await menu.request("t", 42, ["bob"], seen);
    expect(calls).toEqual(["ask bob"]);
    expect(result.requested).toEqual(["bob"]);
  });

  it("lists people already asked on a ready pull request, ticked, whatever its merge gate says", async () => {
    const { menu } = setup({}, openPull({ requested: ["dave"], readiness: "clean" }), false);
    const view = await menu.view("t", 42);
    expect(view.items).toEqual([{ login: "dave", asked: true }]);
  });

  it("offers the menu for the task's own open pull request on a host that can ask", () => {
    const { menu } = setup({});
    const [own] = menu.actions("t", { kind: "merge", after: "close" }, "merge-pr");
    expect(own?.effect).toEqual({ kind: "host", op: "request-review", arg: "42" });
    expect(own?.menu).toBe("review");
    expect(menu.actions("t", { kind: "merge", after: "close", review: "r1" }, "merge-pr")).toEqual(
      [],
    );
    expect(menu.actions("t", { kind: "merge", after: "close" }, "local")).toEqual([]);
  });

  it("offers no menu on a host whose forge cannot ask or check reviewers yet", () => {
    const { menu } = setup({}, openPull(), true, false);
    expect(menu.actions("t", { kind: "merge", after: "close" }, "merge-pr")).toEqual([]);
  });
});
