import { settingsChannels } from "@shared/channels/settings";
import { type EffectivePolicy, NO_POLICY, PolicyLocked } from "@shared/managedPolicy";
import { expect, it, vi } from "vitest";
import type { CoreServices } from "./coreServices";
import { plainSettingsChannels } from "./settingsChannels";
import { openInMemoryDatabase } from "./storage/db";
import { SettingsStore } from "./storage/settingsStore";

// The approved plan for organizations adopting the app (docs/managed-policy.md):
// under disablePersonalResources, Global instructions and skills reads off
// whatever was saved, and turning it on - from Settings or the first mate's
// personal-resources action, which sends this channel - is refused with the
// policy's typed reason, leaving the saved switch alone.
it("reads Global instructions and skills off under the policy and refuses turning it on", () => {
  const settings = new SettingsStore(openInMemoryDatabase());
  settings.setPersonalResourcesEnabled(true);
  let effective: EffectivePolicy = { ...NO_POLICY, disablePersonalResources: true };
  const bringPersonal = vi.fn(async () => {});
  const channels = plainSettingsChannels({
    settings,
    policy: { current: () => ({ sources: [], effective }) },
    placed: { bringPersonal },
  } as unknown as Parameters<typeof plainSettingsChannels>[0] & Partial<CoreServices>);
  const get = channels["inf:settings:personal-resources:get"];
  const set = channels["inf:settings:personal-resources:set"];

  expect(get()).toBe(false);
  let refusal: unknown;
  try {
    set(true);
  } catch (caught) {
    refusal = caught;
  }
  expect(refusal).toBeInstanceOf(PolicyLocked);
  expect(refusal).toMatchObject({
    key: "disablePersonalResources",
    message:
      "Your organization's policy turns off global instructions and skills on this computer, so they stay off.",
  });
  expect(bringPersonal).not.toHaveBeenCalled();
  expect(set(false)).toBe(false);
  expect(settings.getPersonalResourcesEnabled()).toBe(false);

  effective = NO_POLICY;
  expect(set(true)).toBe(true);
  expect(bringPersonal).toHaveBeenCalledOnce();
  expect(get()).toBe(true);
});

// Per-skill choices narrow what crewmates are offered; they cannot override
// the organization's personal-resource or plugin-skill locks.
it("keeps saved skill choices unchanged when policy locks the skill", async () => {
  const settings = new SettingsStore(openInMemoryDatabase());
  settings.setPersonalResourcesEnabled(true);
  settings.setPersonalSkillHidden("meeting-notes", true);
  const plugin = { plugin: "frontend-design@skills-dir", name: "frontend-design", offered: true };
  settings.setPersonalSkillHidden(`${plugin.plugin}/${plugin.name}`, true);
  let effective: EffectivePolicy = { ...NO_POLICY, disablePersonalResources: true };
  const bringPersonal = vi.fn(async () => {});
  const channels = plainSettingsChannels({
    settings,
    policy: { current: () => ({ sources: [], effective }) },
    placed: { bringPersonal },
  } as unknown as Parameters<typeof plainSettingsChannels>[0] & Partial<CoreServices>);
  const get = channels["inf:settings:personal-skills:get"];
  const set = channels["inf:settings:personal-skills:set"];

  await expect(get()).resolves.toEqual([]);
  expect(() => set({ name: "meeting-notes", offered: true })).toThrow(
    expect.objectContaining({ key: "disablePersonalResources" }),
  );

  effective = { ...NO_POLICY, disableClaudePluginSkills: true };
  expect(() => set(plugin)).toThrow(expect.objectContaining({ key: "disableClaudePluginSkills" }));
  expect(new Set(settings.getPersonalSkillsHidden())).toEqual(
    new Set(["meeting-notes", "frontend-design@skills-dir/frontend-design"]),
  );
  expect(bringPersonal).not.toHaveBeenCalled();
});

// The plugin-skill lock must also hold at the request boundary: a folder's
// name cannot stand for a plugin's stored choice (docs/personal-resources.md).
it("accepts separate skill identifiers but refuses a slash in either part", () => {
  const request = settingsChannels["inf:settings:personal-skills:set"].request;
  const plugin = "meeting-notes@claude-plugins-official";
  const name = "meeting-notes";
  const accepts = (identifier: { name: string; plugin?: string }) =>
    request.safeParse([{ ...identifier, offered: true }]).success;

  expect(accepts({ name })).toBe(true);
  expect(accepts({ plugin, name })).toBe(true);
  expect(accepts({ name: `${plugin}/${name}` })).toBe(false);
  expect(accepts({ plugin: `${plugin}/${name}`, name })).toBe(false);
});
