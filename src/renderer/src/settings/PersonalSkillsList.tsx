import * as m from "@shared/i18n/messages.generated";
import { type PersonalSkillView, personalSkillKey } from "@shared/personalSkills";
import { useEffect, useState } from "react";
import { followPolicyChanges } from "../app/followPolicy";
import { focusWithRing, Switch } from "../design";
import { rowStep } from "./panelsWords";
import { SETTINGS_QUIET_TEXT, SectionLabel, SettingError } from "./settingRows";
import { allSaid } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

const keyOf = (skill: PersonalSkillView) => personalSkillKey(skill.name, skill.plugin);

/** What a screen reader says for a row: the name alone does not say whether the skill is offered. */
export function personalSkillSpoken(skill: PersonalSkillView): string {
  return skill.offered
    ? m.settingsPersonalSkillOffered({ name: skill.name })
    : m.settingsPersonalSkillNotOffered({ name: skill.name });
}

export function PersonalSkillRow({
  skill,
  current,
  error,
  onFocus,
  onKey,
  onToggle,
}: {
  skill: PersonalSkillView;
  current: string | null;
  error?: string | undefined;
  onFocus: (key: string) => void;
  onKey: (event: React.KeyboardEvent<HTMLLIElement>, skill: PersonalSkillView) => void;
  onToggle: (skill: PersonalSkillView, offered: boolean) => void;
}) {
  const key = keyOf(skill);
  const spoken = personalSkillSpoken(skill);
  return (
    <li
      data-personal-skill={key}
      data-offered={skill.offered}
      tabIndex={key === current ? 0 : -1}
      aria-label={spoken}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocus(key);
      }}
      onKeyDown={(event) => onKey(event, skill)}
    >
      <span title={skill.name}>{skill.name}</span>
      <Switch
        tabIndex={-1}
        aria-label={spoken}
        checked={skill.offered}
        onChange={(offered) => onToggle(skill, offered)}
      />
      <SettingError error={error} surface="personal-skills" />
    </li>
  );
}

const QUIET = { fontSize: "var(--text-sm)", color: SETTINGS_QUIET_TEXT } as const;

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
 * The skills the main switch offers, inside its setting: one switch each,
 * where off holds that skill back from crewmates
 * (docs/personal-resources.md, "Turning a skill off"). The list is one Tab
 * stop, the row last focused or else the first; the arrows, Home and End move
 * between rows and Space switches the one that has focus.
 */
export function PersonalSkillsList({ pluginsOff }: { pluginsOff: boolean }) {
  const saved = useSettingSave(() => window.infinitary.settings.getPersonalSkills());
  const { refresh, value } = saved;
  const [focused, setFocused] = useState<string | null>(null);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => followPolicyChanges(() => void refresh()), [refresh]);
  if (value === null) return null;
  // A policy push can arrive before a pending read or save returns.
  const skills = pluginsOff ? value.filter((skill) => skill.plugin === undefined) : value;
  const order = skills.map(keyOf);
  const errors = new Map(Object.entries(saved.errors ?? {}));
  const listError = allSaid(
    saved.error,
    ...[...errors].filter(([key]) => !order.includes(key)).map(([, error]) => error),
  );
  const current = focused !== null && order.includes(focused) ? focused : (order[0] ?? null);
  const toggle = (skill: PersonalSkillView, offered: boolean) => {
    const key = keyOf(skill);
    void saved.save(
      () =>
        window.infinitary.settings.setPersonalSkill({
          name: skill.name,
          ...(skill.plugin === undefined ? {} : { plugin: skill.plugin }),
          offered,
        }),
      (list) => list.map((item) => (keyOf(item) === key ? { ...item, offered } : item)),
      key,
    );
  };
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
      <div style={QUIET}>
        {skills.length === 0 ? m.settingsPersonalSkillsEmpty() : m.settingsPersonalSkillsLabel()}
      </div>
      {groups(skills).map((group) => (
        <section key={group.id} aria-label={group.heading} data-personal-skill-group="">
          <SectionLabel>{group.heading}</SectionLabel>
          <ul aria-label={group.heading}>
            {group.rows.map((skill) => (
              <PersonalSkillRow
                key={keyOf(skill)}
                skill={skill}
                current={current}
                error={errors.get(keyOf(skill))}
                onFocus={setFocused}
                onKey={onKey}
                onToggle={toggle}
              />
            ))}
          </ul>
        </section>
      ))}
      <SettingError error={listError} surface="personal-skills" />
    </div>
  );
}
