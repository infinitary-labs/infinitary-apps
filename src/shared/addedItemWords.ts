import * as m from "./i18n/messages.generated.ts";
import type { AddedItem } from "./listings";

/** What Community last said of an added item, in one line, or undefined when nothing waits. */
export function addedStateLine(added: AddedItem): string | undefined {
  if (added.stopped) return m.settingsAddedStopped();
  if (added.withdrawn === "harmful") return m.settingsAddedWithdrawnHarmful();
  if (added.withdrawn === "author") return m.settingsAddedWithdrawnAuthor();
  if (added.withdrawn === "gone") return m.settingsAddedWithdrawnGone();
  if (added.asking) return m.settingsAddedAsking();
  return added.update === undefined
    ? undefined
    : m.settingsAddedUpdateListed({ version: added.update });
}
