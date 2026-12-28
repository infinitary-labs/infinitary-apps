import {
  type ListedAsk,
  type ListedFound,
  type ListedRow,
  type Listing,
  newestListed,
} from "@shared/listings";
import { listedRow, searchListed } from "../../src/core/plugins/listingSearch";

/** The public list as a home holds it, with what it knows of this person's copies. */
export type SharedList = {
  state: ListedFound["state"];
  readAt: number | null;
  listings: Listing[];
  added?: string[];
  blocked?: string[];
  mine?: string[];
  /** Added at an older version than the list's newest. */
  behind?: string[];
};

/**
 * What a home holding `list` answers `inf:settings:listings:find`: the app's
 * own search, with each row's state as given here. How a home tells those
 * states is `src/core/plugins/communityLists.integration.test.ts`'s.
 */
export function foundIn(list: SharedList, ask: ListedAsk): ListedFound {
  const { listings, ...page } = searchListed(list.listings, ask);
  const has = (ids: string[] | undefined, { id }: Listing) => ids?.includes(id) ?? false;
  return {
    ...page,
    state: list.state,
    readAt: list.readAt,
    rows: listings.map(
      (one): ListedRow => ({
        ...listedRow(one),
        ...(has(list.added, one) || has(list.behind, one) ? { added: true } : {}),
        ...(has(list.blocked, one) ? { blocked: true } : {}),
        ...(has(list.mine, one) ? { mine: true } : {}),
        ...(has(list.behind, one) ? { update: newestListed(one).version } : {}),
      }),
    ),
  };
}
