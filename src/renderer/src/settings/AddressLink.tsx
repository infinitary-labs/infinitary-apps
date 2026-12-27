import type { AddedItem } from "@shared/addedItems";
import { type Listing, listedFilesPage } from "@shared/listings";
import "./communityLists.css";

/** Opens a page in the browser, from any of Community's tabs. */
export const openPage = (url: string) =>
  void window.infinitary.app.openExternal(url).catch(() => {});

/** A GitHub address drawn as a link, without its `https://`; `url` may name a page inside it. */
export function AddressLink({ address, url }: { address: string; url: string }) {
  return (
    <button
      type="button"
      className="fm-shared-link"
      data-shared-repository=""
      onClick={() => openPage(url)}
    >
      {address.replace("https://", "")}
    </button>
  );
}

const GITHUB_SOURCE = /^(https:\/\/github\.com\/[^/\s#?]+\/[^/\s#?]+)(?:\/([^#?]+))?$/;

/**
 * The page of the files an added item came from: at the version added when
 * the list still names it, else its folder as it is now. Undefined for a
 * source with no page on GitHub, such as a folder or a package.
 */
export function addedPage(
  { id, source, version }: AddedItem,
  listings: readonly Listing[],
): string | undefined {
  const listing = listings.find((one) => one.id === id);
  const commit = listing?.versions.find((one) => one.version === version)?.commit;
  if (
    listing &&
    commit &&
    source === [listing.repository, listing.folder].filter(Boolean).join("/")
  )
    return listedFilesPage(listing.repository, commit, listing.folder);
  const [, repository, folder] = GITHUB_SOURCE.exec(source) ?? [];
  if (!repository) return undefined;
  return folder ? listedFilesPage(repository, "HEAD", folder) : repository;
}
