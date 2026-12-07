import {
  type ChangePresentation,
  type ChangePresentationRecord,
  changePresentationSchema,
} from "@shared/changePresentation";
import { parseWithZodRefusal } from "@shared/zodRefusal";
import { appTool } from "../axi/appToolWords";

/**
 * Two revisions saying the same thing (show_merge_card): every field but the
 * revision, with each picture named by its bytes rather than the copy's
 * minted name, so staging the same files again reads as the same story.
 */
export function sameStoryWords(saved: ChangePresentation, next: ChangePresentation): boolean {
  const canonical = (story: ChangePresentation): string => {
    const names = new Map(story.assets.map((asset) => [asset.id, asset.uploadSha256]));
    // A free-form part names its pictures inside its HTML, so every name is replaced.
    const named = (value: string): string => {
      let text = value;
      for (const [id, digest] of names) text = text.replaceAll(id, digest);
      return text;
    };
    const walk = (value: unknown): unknown => {
      if (typeof value === "string") return named(value);
      if (Array.isArray(value)) return value.map(walk);
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, walk(item)]),
        );
      return value;
    };
    const { revision: _revision, ...words } = story;
    return JSON.stringify(walk(words));
  };
  return canonical(saved) === canonical(next);
}

/**
 * A story again at a later version of its change, its words unchanged, as the
 * next revision: After media that declares no applicability gets `applicability`.
 */
export function atVersion(
  story: ChangePresentation,
  toHead: string,
  applicability: string,
): ChangePresentation {
  return parseWithZodRefusal(
    changePresentationSchema,
    {
      ...story,
      revision: story.revision + 1,
      head: toHead,
      views: story.views.map((view) => ({
        ...view,
        after: view.after.map((media) => ({
          ...media,
          applicability: media.applicability ?? applicability,
        })),
      })),
    },
    // i18n-exempt: refusal served only to the crewmate
    { prefix: "story", lead: "Story refused" },
  );
}

/**
 * The revision a named one stands for now (INF-2509): itself while it is the
 * newest, or the host's republication of it at a later version, on a pull
 * request or confirmed again on a pushed branch.
 */
export function shownRevision(
  record: ChangePresentationRecord,
  revision: number,
): number | undefined {
  const newest = record.revisions.at(-1);
  if (!newest) return undefined;
  if (newest.revision === revision) return revision;
  const refreshed = record.published ?? record.completion;
  return refreshed?.revision === newest.revision && refreshed.refreshOf === revision
    ? newest.revision
    : undefined;
}

/**
 * The way to a refused completion card, said from the ledger's typed facts
 * (INF-961): a crewmate refused without these words took its story as lost
 * (INF-899). A published story follows a later push on its own (INF-2509);
 * a story its author prepared and never published does not.
 */
export function completionWayOut(
  record: ChangePresentationRecord,
  newest: ChangePresentation,
  head: string,
): string {
  const published = record.published?.revision === newest.revision;
  // INF-2509: a published story follows its pull request's later versions on its own.
  if (published && record.published?.head !== head)
    // i18n-exempt: refusal served only to the crewmate
    return `Story revision ${newest.revision} was published at ${record.published?.head}, and the pushed branch is now at ${head}: show the merge card with presentation ${newest.revision}, and the app republishes it at the pushed version.`;
  if (newest.head !== head)
    // i18n-exempt: refusal served only to the crewmate
    return `Story revision ${newest.revision} was prepared at ${newest.head} and never published, and the pushed branch is now at ${head}. Prepare a new story revision at the pushed version with ${appTool("prepare_change")}, keeping its base and title, publish it with ${appTool("open_change")}, then show the merge card with the revision ${appTool("prepare_change")} returns as presentation.`;
  if (!published || record.publication?.state !== "confirmed")
    // i18n-exempt: refusal served only to the crewmate
    return `Story revision ${newest.revision} is prepared at the pushed version but not yet published and read back: publish it with ${appTool("open_change")}, then show the merge card with presentation ${newest.revision}.`;
  // i18n-exempt: refusal served only to the crewmate
  return `The newest story is revision ${newest.revision}: show the merge card with presentation ${newest.revision}.`;
}

/** The refusal when the committed code is ahead of the pushed branch. */
export function pushFirst(committed: string, pushed: string): string {
  // i18n-exempt: refusal served only to the crewmate
  return `The current code changed before the merge card: the branch is at ${committed}, and the pushed branch at ${pushed}. Push it; the app republishes the published story at the pushed version.`;
}
