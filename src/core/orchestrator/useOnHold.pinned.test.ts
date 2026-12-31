import {
  placementPinnedGoneWait,
  placementPinnedLeftOutWait,
  placementPinnedWait,
  placementUseOnWait,
} from "@shared/placement";
import { describe, expect, it } from "vitest";
import type { CrewCore } from "./crewCore";
import { boundLeftOutWait, limitWaitFor } from "./useOnHold";

/**
 * What a task of a project that fixed one account says while it waits
 * (docs/subscriptions-tab.md, "A project's Account"): the line names that
 * account, says it was removed, or says its Use on leaves the project out;
 * a project that fixed none keeps the Use on wait as before.
 */
const RECORD = { id: "task-1", repoId: "repo-1", projectId: "proj-p" };
const OBSERVATORY = "Observatory";

/** The parts of a core the wait reads: the project's name and account, and the accounts' labels. */
function core(pin: string | undefined, labels: Record<string, string>, leftOut = false) {
  return {
    options: {
      repos: {
        projectOf: () => ({
          id: "proj-p",
          key: "OBS",
          name: OBSERVATORY,
          repositories: 1,
          ...(pin ? { account: pin } : {}),
        }),
      },
      accounts: {
        labelOf: (accountId: string) => labels[accountId],
        allowsTask: () => !leftOut,
      },
    },
  } as unknown as Pick<CrewCore, "options">;
}

describe("the wait of a project that fixed one account", () => {
  it("keeps the Use on wait for a project that fixed none", () => {
    expect(limitWaitFor(core(undefined, {}), RECORD, { useOnOnly: true })).toEqual(
      placementUseOnWait(OBSERVATORY),
    );
  });

  it("says nothing when Use on is not what left the work out", () => {
    expect(limitWaitFor(core("acct_b", { acct_b: "Studio" }), RECORD, {})).toBeUndefined();
  });

  it("names the fixed account while it cannot run work", () => {
    const wait = limitWaitFor(core("acct_b", { acct_b: "Studio" }), RECORD, { useOnOnly: true });
    expect(wait).toEqual(placementPinnedWait(OBSERVATORY, "Studio"));
    expect(JSON.stringify(wait)).toContain("Studio");
  });

  it("says the account was removed once nothing holds it", () => {
    expect(boundLeftOutWait(core("acct_b", {}), RECORD)).toEqual(
      placementPinnedGoneWait(OBSERVATORY),
    );
  });

  it("says its Use on leaves the project out when it does", () => {
    expect(boundLeftOutWait(core("acct_b", { acct_b: "Studio" }, true), RECORD)).toEqual(
      placementPinnedLeftOutWait(OBSERVATORY, "Studio"),
    );
  });

  it("reads a computer's account by its own id and computer", () => {
    const seen: [string, string | undefined][] = [];
    const attached = core("acct_b@mini", {});
    const accounts = attached.options.accounts;
    if (!accounts) throw new Error("the stand-in has accounts");
    accounts.labelOf = (accountId: string, deviceId?: string) => {
      seen.push([accountId, deviceId]);
      return "Studio";
    };
    limitWaitFor(attached, RECORD, { useOnOnly: true });
    expect(seen).toEqual([["acct_b", "mini"]]);
  });
});
