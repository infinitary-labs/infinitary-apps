import type { TurnImage } from "@shared/cards";
import type { ModelSession } from "../session/session";
import type { InboxRow } from "../storage/inboxStore";
import { laneOwnWords } from "./wakes";

/**
 * What a turn of `rows` hands its message hooks, where the home runs hooks
 * (docs/hooks.md, "At a message"): the words of the rows this conversation has
 * not read yet (`laneOwnWords`), never the lead or the standing facts the
 * prompt adds around them.
 */
export function rowsHookPrompt(
  hears: boolean,
  rows: readonly InboxRow[],
  held: ReadonlySet<number>,
): string | undefined {
  const fresh = rows.filter((row) => !held.has(row.id));
  return hears ? laneOwnWords(fresh) : undefined;
}

/**
 * Hands a turn's prompt to its session, `hookPrompt` only where there is
 * one, and answers whether the session left it unread.
 */
export async function promptTurn(
  session: ModelSession | undefined,
  served: string,
  images: TurnImage[] | undefined,
  order: string | undefined,
  hookPrompt: string | undefined,
): Promise<boolean> {
  if (session?.promptOrJoin)
    return (
      (hookPrompt !== undefined
        ? await session.promptOrJoin(served, images, order, hookPrompt)
        : await session.promptOrJoin(served, images, order)) === "unread"
    );
  if (hookPrompt !== undefined) await session?.prompt(served, images, order, hookPrompt);
  else if (images?.length) await session?.prompt(served, images, order);
  else if (order) await session?.prompt(served, undefined, order);
  else await session?.prompt(served);
  return false;
}
