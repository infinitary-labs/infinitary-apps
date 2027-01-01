import type { MergeWay, MergeWays } from "@shared/batches";
import { type Forge, type ForgeChange, ForgeError, type ForgeRuleset } from "./forge";

/**
 * The merges a project allows once its default branch's rules are counted
 * (docs/forge.md, "Batches of your own"): a rule set that lists merge
 * methods allows only those, and a linear history refuses a merge commit.
 * Read from the host's own answers; nothing is assumed allowed.
 */
export function waysUnderRules(allowed: MergeWays, rules: readonly ForgeRuleset[]): MergeWays {
  let ways = { ...allowed };
  for (const set of rules) {
    if (set.mergeMethods) {
      const methods = new Set(set.mergeMethods);
      ways = {
        squash: ways.squash && methods.has("squash"),
        rebase: ways.rebase && methods.has("rebase"),
        merge: ways.merge && methods.has("merge"),
      };
    }
    if (set.rules.includes("required_linear_history")) ways = { ...ways, merge: false };
  }
  return ways;
}

/**
 * The merge a merge card's click sends for one change (docs/forge.md, "A
 * requested merge"), read from where the project lives right before it goes
 * out: the project's chosen merge, or with none chosen a squash where the
 * project allows one, otherwise a rebase merge, then a merge commit
 * (`changeMergeWay`). Undefined for a host with no merges of its own to read,
 * such as a plain push to the default branch. Throws a refusal, with nothing
 * sent, when the project allows none, or no longer allows the chosen one:
 * another merge could not be taken back.
 */
export async function wayToSend(
  forge: Pick<Forge, "mergeWays" | "place" | "label">,
  change: ForgeChange,
  chosen?: MergeWay,
): Promise<MergeWay | undefined> {
  if (!forge.mergeWays) return undefined;
  const ways = await forge.mergeWays();
  if (chosen && !ways[chosen])
    throw new MergeWayNotAllowed(
      "method",
      // i18n-exempt: a refusal's English words, served to the crewmate; the person reads the catalog's kept line
      `this project's Merge method is ${WAY_WORDS[chosen]}, which its settings${forge.place ? ` on ${forge.place}` : ""} no longer allow, so ${forge.label(change)} was not sent; allow it there or change Merge method in Settings → Projects, then merge again`,
    );
  const way = chosen ?? changeMergeWay(ways);
  if (way) return way;
  throw new MergeWayNotAllowed(
    "no-method",
    // i18n-exempt: a refusal's English words, served to the crewmate; the person reads the catalog's kept line
    `this project's settings${forge.place ? ` on ${forge.place}` : ""} allow none of a squash, a rebase merge or a merge commit, so ${forge.label(change)} was not sent; allow one of them there, then merge again`,
  );
}

/**
 * The app's own refusal to send a merge, before anything reaches the host.
 * `stop` tells a kept merge apart from a refusal of the host's, which its
 * crewmate could fix: only a setting clears this one.
 */
export class MergeWayNotAllowed extends ForgeError {
  constructor(
    readonly stop: "method" | "no-method",
    message: string,
  ) {
    super("refused", message, true);
  }
}

// i18n-exempt: the English words of a refusal's `ForgeError`, not a catalog label
const WAY_WORDS: Record<MergeWay, string> = {
  squash: "squash",
  rebase: "rebase merge",
  merge: "merge commit",
};

/**
 * The merge one change's own pull request takes: a squash first, unlike a
 * batch of one (`mergeWayFor`), which keeps the commit the app wrote.
 */
export function changeMergeWay(ways: MergeWays): MergeWay | undefined {
  if (ways.squash) return "squash";
  if (ways.rebase) return "rebase";
  if (ways.merge) return "merge";
  return undefined;
}
