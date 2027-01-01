import { CARD_SIZES } from "../cards/cardGeometry";
import { THREAD_STAGE_MARGIN } from "../cards/threadGeometry";

/**
 * How wide a side rail is, in px. The stylesheet draws the same arithmetic
 * (design/tokens/spacing.css) so a rail follows the window without a
 * render; this is what the edge reads to step, stop and save.
 */
export const RAIL_MIN_WIDTH = 300;

/** What two rails at their widest leave between them: a card of the usual size and its margins. */
export const RAIL_CARD_ROOM = CARD_SIZES.regular + THREAD_STAGE_MARGIN;

export function railMaxWidth(windowWidth: number): number {
  return Math.max(RAIL_MIN_WIDTH, Math.floor((windowWidth - RAIL_CARD_ROOM) / 2));
}

export function clampRailWidth(width: number, windowWidth: number): number {
  return Math.round(Math.min(railMaxWidth(windowWidth), Math.max(RAIL_MIN_WIDTH, width)));
}

/** A rail's width from its saved share of the window; none is the default, a fifth. */
export function railWidthOf(share: number | undefined, windowWidth: number): number {
  return clampRailWidth(share === undefined ? windowWidth / 5 : share * windowWidth, windowWidth);
}
