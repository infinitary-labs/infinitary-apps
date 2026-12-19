// The chimes a new card may play (docs/new-card-sound.md), apart from the
// look so the settings store, the window and the first mate's setting read
// one list.

/** The chimes, in the order Settings lists them; the first is the default. */
export const NEW_CARD_CHIMES = ["glass", "bell", "marimba", "drop", "dingdong"] as const;
export type NewCardChime = (typeof NEW_CARD_CHIMES)[number];
/** The chime that plays until someone picks another, the captain's choice on issue #396. */
export const DEFAULT_NEW_CARD_CHIME: NewCardChime = "glass";

/** A saved chime this build plays: one a newer build saved, or none, plays the default. */
export function newCardChimeOf(saved: string | undefined): NewCardChime {
  return (NEW_CARD_CHIMES as readonly string[]).includes(saved ?? "")
    ? (saved as NewCardChime)
    : DEFAULT_NEW_CARD_CHIME;
}
