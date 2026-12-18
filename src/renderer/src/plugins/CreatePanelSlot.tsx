import * as m from "@shared/i18n/messages.generated";
import { IconButton } from "../design";
import { createPanelSlot, useCreatePanelSlotForm } from "./createPanelSlotStore";

const plusIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const closeIcon = (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/**
 * The create-your-own-panel slot (docs/first-launch.md): an outline at the
 * top of the left rail, the app's own chrome with no title row, chevron or
 * attribution. A click starts the ask in the message box; Hide takes it away
 * for good, as "hide it" to the Firstmate does. The full form reserves card
 * room as an expanded panel does and the compact row none, as a collapsed
 * header (design/styles.css). Either is one of the window's parts F6 moves
 * between (app/regions.ts). Its look lives in design/styles.css, keyed on the
 * data attributes set here.
 */
export function CreatePanelSlot() {
  const form = useCreatePanelSlotForm();
  if (!form) return null;
  const title = form === "full" ? m.panelCreateTitle() : m.panelCreateAnother();
  return (
    <section data-create-panel-slot={form} data-window-region="panel" aria-label={title}>
      <button
        type="button"
        data-create-panel-slot-ask=""
        onClick={() => createPanelSlot.startAsk()}
      >
        <span style={{ display: "inline-flex", flex: "0 0 auto", color: "var(--fg-3)" }}>
          {plusIcon}
        </span>
        <span data-create-panel-slot-title="">{title}</span>
        {form === "full" && (
          <span style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
            {m.panelCreateHint()}
          </span>
        )}
      </button>
      <span data-create-panel-slot-hide="">
        <IconButton
          label={m.panelHide()}
          size={24}
          onClick={() => createPanelSlot.hide()}
          style={{ color: "var(--fg-3)" }}
        >
          {closeIcon}
        </IconButton>
      </span>
    </section>
  );
}
