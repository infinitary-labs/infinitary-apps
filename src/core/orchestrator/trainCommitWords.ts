import { said, saidMark } from "@shared/i18n/said";
import type { Forge } from "../forge";

/**
 * The line a merge card opens with where the click may add the change to its
 * host's merge train, which writes the merge or squash commit it creates from
 * the project's own templates and so never sends the saved subject and body
 * (docs/forge.md, "The host's merge queue"). An unreadable setting is said
 * conditionally, since the click reads it again and may still queue; a host
 * without trains, or with them off, says nothing.
 */
export async function trainCommitWordsLine(
  forge: Pick<Forge, "mergesOnTrain" | "place">,
  version: { number: number; headSha: string },
): Promise<string> {
  // The forge that does the merge names itself: the task's own project may live on another host.
  const { place } = forge;
  if (!forge.mergesOnTrain || !place) return "";
  const on = await forge.mergesOnTrain(version).then(
    (read) => read,
    () => undefined,
  );
  if (on === false) return "";
  return `<p>${saidMark(said(on ? "cardTrainCommitWords" : "cardTrainCommitWordsMaybe", { place }))}</p>\n`;
}
