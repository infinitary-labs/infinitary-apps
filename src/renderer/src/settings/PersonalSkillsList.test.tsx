import * as m from "@shared/i18n/messages.generated";
import type { PersonalSkillView } from "@shared/personalSkills";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PersonalSkillRow } from "./PersonalSkillsList";

/**
 * Each skill row says whether it is on or off. A screen reader that hears
 * only the skill name cannot tell.
 */
const OFFERED: PersonalSkillView = { name: "meeting-notes", offered: true };
const HELD: PersonalSkillView = { name: "trip-planner", offered: false };

function row(skill: PersonalSkillView): string {
  return renderToStaticMarkup(
    <PersonalSkillRow
      skill={skill}
      current={null}
      onFocus={() => {}}
      onKey={() => {}}
      onToggle={() => {}}
    />,
  );
}

describe("a personal skill row's spoken label", () => {
  it("says whether the skill is offered, on the row and on its switch", () => {
    const offered = m.settingsPersonalSkillOffered({ name: "meeting-notes" });
    const held = m.settingsPersonalSkillNotOffered({ name: "trip-planner" });
    expect(row(OFFERED).match(new RegExp(`aria-label="${offered}"`, "g"))).toHaveLength(2);
    expect(row(HELD).match(new RegExp(`aria-label="${held}"`, "g"))).toHaveLength(2);
  });
});
