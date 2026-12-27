/**
 * A registry of thousands of listings, in the shapes people's own listings take: one to four
 * versions each, some in a folder, several from one author.
 */

import { createHash } from "node:crypto";
import { indexText, listingPath, listingText } from "../../scripts/registry/rules.mjs";
import type { Listing } from "../../src/shared/listings";
import type { FakeRegistry } from "./registryGitHub";

const THINGS =
  "receipt standup changelog trip release test interview bill reading garden focus weather".split(
    " ",
  );
const DOERS = "filer notes planner checklist finder digest timer clock tracker board".split(" ");
const LINES = [
  "Files receipts from your inbox into a spreadsheet you name.",
  "Turns merged changes into release notes in your own voice.",
  "Compares routes and stays for your dates, with prices.",
  "Days left until the next release, and what still blocks it.",
];

export const commitId = (text: string) => createHash("sha1").update(text).digest("hex");

export function manyListings(count: number): Listing[] {
  return Array.from({ length: count }, (_, i) => {
    const thing = THINGS[i % THINGS.length] as string;
    const doer = DOERS[Math.floor(i / THINGS.length) % DOERS.length] as string;
    const id = `${thing}-${doer}-${String(i).padStart(5, "0")}`;
    const author = `maker-${commitId(String(i % Math.ceil(count / 3))).slice(0, 7)}`;
    return {
      id,
      kind: i % 3 ? "runbook" : "panel",
      name: `${thing[0]?.toUpperCase()}${thing.slice(1)} ${doer} ${i}`,
      description: LINES[i % LINES.length] as string,
      author,
      repository: `https://github.com/${author}/${id}`,
      repositoryId: 700_000_000 + i * 37,
      ...(i % 2 ? { folder: `items/${id}` } : {}),
      license: "MIT",
      versions: Array.from({ length: 1 + (i % 4) }, (_, v) => ({
        version: `1.${v}.0`,
        commit: commitId(`${id} ${v}`),
        listedOn: `2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + v * 7).padStart(2, "0")}`,
      })),
    };
  });
}

export const newestOf = (listing: Listing) => listing.versions.at(-1)?.commit as string;

/** Puts `listings` on the registry branch, and each one's repository on GitHub with its listed commits. */
export function publish(hub: FakeRegistry, listings: Listing[], index = indexText(listings)) {
  const text = (content: string) => ({ content, mode: "100644" });
  hub.refs.registry = hub.commit([hub.refs.registry as string], {
    "README.md": text("# Registry\n"),
    "index.json": text(index),
    ...Object.fromEntries(
      listings.map((each) => [listingPath(each.id), text(listingText(each))] as const),
    ),
  });
  for (const [i, each] of listings.entries()) {
    const branch = each.versions.map(({ commit }, v) => ({
      oid: commit,
      committedDate: `2026-11-${String(v + 1).padStart(2, "0")}T10:00:00Z`,
    }));
    // Half have gone on past what they listed.
    if (i % 2)
      branch.push({ oid: commitId(`${each.id} later`), committedDate: "2026-12-20T10:00:00Z" });
    hub.repositories.set(new URL(each.repository).pathname.slice(1), {
      id: each.repositoryId,
      private: false,
      owner: { id: i },
      branch,
    });
  }
}

export const repositoryOf = (hub: FakeRegistry, listing: Listing) =>
  hub.repositories.get(new URL(listing.repository).pathname.slice(1)) as NonNullable<
    ReturnType<FakeRegistry["repositories"]["get"]>
  >;
