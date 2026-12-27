import type { ListedAddAnswer, ListedLook, Listing, ListingsView } from "@shared/listings";
import type { ManagedPolicy } from "@shared/managedPolicy";
import { gitSourceOf, judgeSource, limitsSources } from "./installSources";
import type { ListingIndex } from "./listingIndex";
import type { PluginInstaller } from "./pluginInstaller";

/**
 * Settings, Community's lists as the home answers them
 * (docs/personal-panels.md, "In Community"): the public list with what this
 * home knows of each listing, a look at one and its Add. The installer owns
 * every fetch and add, so a press here and asking the first mate are one path.
 */
export type CommunityLists = {
  view: (fresh: boolean) => Promise<ListingsView>;
  /** The listings as last read, asking for nothing, or null when none ever were. */
  held: () => Promise<readonly Listing[] | null>;
  look: (id: string) => Promise<ListedLook>;
  add: (id: string) => Promise<ListedAddAnswer>;
};

export function communityLists({
  listings,
  installer,
  policy,
}: {
  listings: Pick<ListingIndex, "view" | "held">;
  installer: Pick<PluginInstaller, "addListed" | "lookListed" | "holdsListed">;
  policy?: () => ManagedPolicy;
}): CommunityLists {
  return {
    async view(fresh) {
      const view = await listings.view(fresh);
      const limits = policy?.();
      const limited = limits && limitsSources(limits) ? limits : undefined;
      const ids = (rows: ListingsView["listings"]) => rows.map((one) => one.id);
      return {
        ...view,
        added: ids(view.listings.filter((one) => installer.holdsListed(one))),
        // The address as listed: an add also judges where the person's git settings send it.
        blocked: limited
          ? ids(
              view.listings.filter(
                (one) => !judgeSource(limited, [gitSourceOf(one.repository)]).allowed,
              ),
            )
          : [],
      };
    },
    held: () => listings.held(),
    look: (id) => installer.lookListed(id),
    add: (id) => installer.addListed(id),
  };
}
