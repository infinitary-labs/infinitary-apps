import { z } from "zod";
import type { ActionLine } from "./actions";
import { COMPUTER } from "./deviceNames";
import * as m from "./i18n/messages.generated";
import { personalSkillChangeSchema } from "./personalSkills";
import { enabledValue } from "./settingValues";

/** Settings → Intelligence's personal instructions and skills, for crewmates (docs/personal-resources.md). */
export const personalLines = {
  "personal-resources": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:personal-resources:set",
    current: "inf:settings:personal-resources:get",
    value: z.strictObject({ enabled: z.boolean() }),
    // i18n-exempt: served to the first mate, a model, never shown
    line: `Use each ${COMPUTER.one}'s own global instructions and skills for crewmates when asked. Crew rules govern delivery; personal instructions guide style and judgment. MCP and hooks stay off.`,
    toRequest: (v) => [v.enabled],
    readValue: enabledValue,
    done: (v) =>
      v.enabled ? m.settingsPersonalResourcesDoneOn() : m.settingsPersonalResourcesDoneOff(),
  },
  "personal-skill": {
    area: "intelligence",
    tier: "asked",
    change: "inf:settings:personal-skills:set",
    current: "inf:settings:personal-skills:get",
    value: personalSkillChangeSchema,
    // i18n-exempt: served to the first mate, a model, never shown
    line: "Turn one personal skill on or off for crewmates when asked: {name, offered}, with the plugin's id as {plugin} for a Claude Code plugin's skill. Read the skills first. Turned off, crewmates are no longer offered it from their next session; the person's own agents keep it. It matters only while global instructions and skills are on.",
    toRequest: (v) => [v],
    readValue: (current) => ({ skills: current }),
    done: (v) =>
      v.offered
        ? m.settingsPersonalSkillOffered({ name: v.name as string })
        : m.settingsPersonalSkillNotOffered({ name: v.name as string }),
  },
} satisfies Record<string, ActionLine>;
