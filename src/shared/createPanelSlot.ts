/**
 * The create-your-own-panel slot (captain, 2026-10-06; docs/first-launch.md
 * "The create-your-own-panel slot"): an outline at the top of the left rail,
 * shown once three of the captain's crewmates have finished their tasks
 * (captain, 2026-10-12), that teaches panels can be made. A click starts the
 * ask in the message box. Until the captain has a panel of their own it is an
 * empty panel-sized box; from then on it is one header-high row.
 *
 * The slot is the app's own chrome, not a panel: it takes no rail slot,
 * wears no title row, and is listed among the captain's surfaces by its id
 * only so "hide it" reaches it like any app panel (`hiddenPanels`).
 */

/** Its surface id: what `app_change panel` and the slot's own Hide write in `hiddenPanels`. */
export const CREATE_PANEL_SLOT_ID = "create-panel";

/**
 * Its name in the captain's surfaces, which the first mate reads. The words on
 * screen are the catalog's (`panelCreate*`).
 */
// i18n-exempt: served to the first mate (the surfaces list)
export const CREATE_PANEL_SLOT_TITLE = "Create your own panel";

/** Where the slot sits: always the top of the left rail; it is never moved. */
export const CREATE_PANEL_SLOT_PLACEMENT = { x: "left", y: "top" } as const;

/** The typed facts the slot reads; none of them is a flag the app sets for it. */
export type CreatePanelSlotFacts = {
  /** When the third of the captain's crewmates finished its task (the first-run record); absent = not yet. */
  thirdCrewmateDoneAt: number | undefined;
  /** The captain's panels switch in Settings, off in safe mode too. */
  panelsOn: boolean;
  /** Whether a panel of the captain's own exists; null until the first snapshot arrives. */
  ownPanel: boolean | null;
  /** Hidden by the captain's word or the slot's own Hide. */
  hidden: boolean;
};

/** `full` is the panel-sized box; `compact` the row beside panels of the captain's own. */
export type CreatePanelSlotForm = "full" | "compact";

/** The form the slot takes, or null while it does not show. */
export function createPanelSlotForm(facts: CreatePanelSlotFacts): CreatePanelSlotForm | null {
  if (facts.thirdCrewmateDoneAt === undefined || !facts.panelsOn || facts.hidden) return null;
  // Before the first snapshot either form could be wrong, and a swap would jump.
  if (facts.ownPanel === null) return null;
  return facts.ownPanel ? "compact" : "full";
}
