import * as m from "@shared/i18n/messages.generated";
import { type PersonalSkillView, personalSkillKey } from "@shared/personalSkills";
import { useEffect, useState } from "react";
import { focusWithRing, Switch } from "../design";
import { rowStep } from "./panelsWords";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingError, SettingRow } from "./settingRows";
import { useSettingSave } from "./useSettingSave";

const keyOf = (skill: PersonalSkillView) => personalSkillKey(skill.name, skill.plugin);

/** The skill folders' skills first, then each Claude Code plugin's under the plugin's name. */
function groups(
  skills: readonly PersonalSkillView[],
): { id: string; heading: string; rows: PersonalSkillView[] }[] {
  const loose = skills.filter((skill) => skill.plugin === undefined);
  const byPlugin = new Map<string, PersonalSkillView[]>();
  for (const skill of skills) {
    if (skill.plugin === undefined) continue;
    byPlugin.set(skill.plugin, [...(byPlugin.get(skill.plugin) ?? []), skill]);
  }
  return [
    ...(loose.length > 0
      ? [{ id: "folders", heading: m.settingsPersonalSkillsFolders(), rows: loose }]
      : []),
    ...[...byPlugin].map(([id, rows]) => ({
      id: `plugin:${id}`,
      heading: rows[0]?.pluginName ?? id,
      rows,
    })),
  ];
}

function focusRow(key: string): void {
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>(`[data-personal-skill="${CSS.escape(key)}"]`);
    if (row) focusWithRing(row);
  });
}

/**
 * One switch per personal skill: on means crewmates are offered it
 * (docs/personal-resources.md, "Turning a skill off"). The list is one Tab
 * stop, the row last focused or else the first; the arrows, Home and End move
 * between rows and Space switches the one that has focus.
 */
export function PersonalSkillsList({ pluginsOff }: { pluginsOff: boolean }) {
  const saved = useSettingSave(() => window.infinitary.settings.getPersonalSkills());
  const { refresh, saving, value } = saved;
  const [focused, setFocused] = useState<string | null>(null);
  useEffect(() => {
    void pluginsOff;
    if (!saving) void refresh();
  }, [pluginsOff, refresh, saving]);
  if (value === null) return null;
  // A policy push can arrive before a pending read or save returns.
  const skills = pluginsOff ? value.filter((skill) => skill.plugin === undefined) : value;
  const order = skills.map(keyOf);
  const current = focused !== null && order.includes(focused) ? focused : (order[0] ?? null);
  const toggle = (skill: PersonalSkillView, offered: boolean) =>
    void saved.save(() =>
      window.infinitary.settings.setPersonalSkill({
        name: skill.name,
        ...(skill.plugin === undefined ? {} : { plugin: skill.plugin }),
        offered,
      }),
    );
  const onKey = (event: React.KeyboardEvent<HTMLLIElement>, skill: PersonalSkillView) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target !== event.currentTarget)
      return;
    if (event.key === " ") {
      event.preventDefault();
      toggle(skill, !skill.offered);
      return;
    }
    const next = rowStep(event.key, order, keyOf(skill));
    if (next === null) return;
    event.preventDefault();
    setFocused(next);
    focusRow(next);
  };
  return (
    <div data-personal-skills="">
      {skills.length === 0 ? (
        <SettingRow
          id="personal-skills-empty"
          title={m.settingsPersonalSkillsLabel()}
          description={m.settingsPersonalSkillsEmpty()}
          control={null}
        />
      ) : (
        <div>
          <div
            style={{
              marginTop: SECTION_GAP,
              fontSize: "var(--text-base)",
              fontWeight: 500,
              color: "var(--fg-1)",
            }}
          >
            {m.settingsPersonalSkillsLabel()}
          </div>
          {groups(skills).map((group, index) => (
            <section
              key={group.id}
              aria-label={group.heading}
              style={{ marginTop: index === 0 ? ROW_GAP : SECTION_GAP }}
            >
              <SectionLabel>{group.heading}</SectionLabel>
              <ul
                aria-label={group.heading}
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: ROW_GAP,
                }}
              >
                {group.rows.map((skill) => {
                  const key = keyOf(skill);
                  return (
                    <li
                      key={key}
                      data-personal-skill={key}
                      data-offered={skill.offered}
                      tabIndex={key === current ? 0 : -1}
                      aria-label={skill.name}
                      onFocus={(event) => {
                        if (event.target === event.currentTarget) setFocused(key);
                      }}
                      onKeyDown={(event) => onKey(event, skill)}
                      style={{ outlineOffset: -1, borderRadius: "var(--radius-m)" }}
                    >
                      <SettingRow
                        title={skill.name}
                        description={null}
                        control={
                          <Switch
                            tabIndex={-1}
                            aria-label={skill.name}
                            checked={skill.offered}
                            disabled={saved.saving}
                            onChange={(offered) => toggle(skill, offered)}
                          />
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      <SettingError error={saved.error} surface="personal-skills" />
    </div>
  );
}
