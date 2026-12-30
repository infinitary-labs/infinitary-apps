import { describe, expect, it } from "vitest";
import { type Forge, ForgeAllowanceSpent } from "../forge";
import { WatchRound } from "./watchRound";

/**
 * Outside request #3575: a Bitbucket refusal holds every timed read through
 * its sign-in, and the merges the person approved go first when the hold
 * ends. GitLab, which also reads one item at a time, keeps each watch's own
 * wait.
 */
const MINUTE = 60_000;
const START = Date.parse("2026-12-30T09:00:00Z");
const SPENT = new ForgeAllowanceSpent(START + MINUTE, "Bitbucket answered 429", "transient");

const forgeOf = (kind: "bitbucket" | "gitlab", signIn: string) =>
  ({
    kind,
    signInKey: () => signIn,
    ...(kind === "bitbucket" ? { sharedAllowance: true } : {}),
  }) as Partial<Forge> as Forge;

const OCTO = forgeOf("bitbucket", "bitbucket.org/octo");
const HUBOT = forgeOf("bitbucket", "bitbucket.org/hubot");
const GITLAB = forgeOf("gitlab", "gitlab.com/octo");
const FORGES: Record<string, Forge> = {
  "octo-notes": OCTO,
  "octo-map": OCTO,
  "hubot-notes": HUBOT,
  "gitlab-notes": GITLAB,
};

function roundOf(stopped: string[] = [], run: (taskId: string) => Promise<void> = async () => {}) {
  const place = (taskId: string) => {
    const forge = FORGES[taskId];
    return forge && { project: taskId, forge };
  };
  return new WatchRound({
    runPlace: place,
    changePlace: place,
    readRun: () => Promise.reject(new Error("no run is read here")),
    stoppedMerges: { taskIds: () => stopped, run },
  });
}

describe("a refusal on a host whose calls spend one allowance (#3575)", () => {
  it("holds every timed read through that Bitbucket sign-in, and no other", () => {
    const round = roundOf();
    round.refused(OCTO, SPENT);
    const at = START + MINUTE / 2;
    expect(round.changeJoins("octo-map", at)).toBe(false);
    expect(round.runsJoin("octo-notes", at)).toBe(false);
    expect(round.changeHeld("octo-notes", at)).toBe(true);
    expect(round.heldUntil(OCTO, at)).toBe(START + MINUTE);
    expect(round.changeJoins("hubot-notes", at)).toBe(true);
    expect(round.changeJoins("octo-map", START + MINUTE)).toBe(true);
  });

  it("leaves a GitLab watch its own wait", () => {
    const round = roundOf();
    round.refused(GITLAB, new ForgeAllowanceSpent(START + MINUTE, "GitLab answered 429"));
    expect(round.changeJoins("gitlab-notes", START + 1000)).toBe(true);
    expect(round.changeHeld("gitlab-notes", START + 1000)).toBe(false);
  });

  it("runs the merges stopped on that sign-in alone, and reads once they have settled", async () => {
    const ran: string[] = [];
    let settled = () => {};
    const round = roundOf(["octo-notes", "hubot-notes", "gitlab-notes"], (taskId) => {
      ran.push(taskId);
      return new Promise((resolve) => {
        settled = resolve;
      });
    });
    round.refused(OCTO, SPENT);
    expect(round.changeJoins("octo-map", START + MINUTE)).toBe(false);
    expect(ran).toEqual(["octo-notes"]);
    settled();
    await new Promise((resolve) => setImmediate(resolve));
    expect(round.changeJoins("octo-map", START + MINUTE + 1000)).toBe(true);
    expect(ran).toEqual(["octo-notes"]);
  });

  it("reads again after five minutes when a merge never settles", () => {
    const round = roundOf(["octo-notes"], () => new Promise(() => {}));
    round.refused(OCTO, SPENT);
    expect(round.changeJoins("octo-map", START + MINUTE)).toBe(false);
    expect(round.changeJoins("octo-map", START + 5 * MINUTE)).toBe(false);
    expect(round.changeJoins("octo-map", START + 6 * MINUTE)).toBe(true);
  });
});
