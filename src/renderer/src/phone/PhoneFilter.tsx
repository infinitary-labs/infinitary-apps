import * as m from "@shared/i18n/messages.generated";
import { offersProject } from "@shared/projectFocus";
import { projectFocus, usePillsWhileOpen, useProjectFocus } from "../app/projectFocus";
import { CHECK } from "./icons";
import { projectCounts } from "./PhoneBar";
import { PhoneSheet } from "./PhoneSheet";
import { usePhoneStore } from "./phoneStore";

/** The Filter sheet (design skill PhoneView): All projects first, then each project; a pick applies and closes. */
export function PhoneFilter() {
  const { pills: live, focus } = useProjectFocus();
  // Mounted only while the sheet is open.
  const pills = usePillsWhileOpen(live, true);
  const setFilterOpen = usePhoneStore((s) => s.setFilterOpen);
  const close = () => setFilterOpen(false);
  if (!pills) return null;
  const gone = (id: string | null) => id !== null && !offersProject(live, id);
  const pick = (id: string | null) => {
    if (gone(id)) return;
    projectFocus.pick(id);
    close();
  };
  return (
    <PhoneSheet name="filter" title={m.phoneFilterTitle()} onClose={close}>
      <h2 className="phone-label">{m.phoneFilterProject()}</h2>
      <div className="phone-list" role="radiogroup" aria-label={m.phoneFilterProject()}>
        {[
          {
            id: null,
            name: m.shellProjectAll(),
            waiting: pills.waiting,
            working: pills.working,
            idle: pills.idle,
          },
          ...pills.projects,
        ].map((row) => (
          // biome-ignore lint/a11y/useSemanticElements: a pick closes the sheet, so each row is a press rather than a form's radio
          <button
            key={row.id ?? "all"}
            type="button"
            role="radio"
            aria-checked={row.id === focus}
            aria-disabled={gone(row.id) || undefined}
            className="phone-row"
            data-phone-project={row.id ?? "all"}
            onClick={() => pick(row.id)}
          >
            <span className="phone-row-words">
              <span>{row.name}</span>
              <small>{projectCounts(row)}</small>
            </span>
            {row.id === focus && <span className="phone-check">{CHECK}</span>}
          </button>
        ))}
      </div>
    </PhoneSheet>
  );
}
