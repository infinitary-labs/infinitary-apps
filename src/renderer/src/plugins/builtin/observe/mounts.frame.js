// @ts-check
/**
 * Observe's Panels group (docs/dev-observe.md, "Panels are not sessions"):
 * one non-selectable row per mount, or why the captain's panels are off.
 *
 * @typedef {import("@shared/personal/manifest").PersonalExtensionView} Mount
 * @typedef {import("@shared/preferences").ShellPreferences} Preferences
 */
import { badge, el } from "./dom.frame.js";

/**
 * What a reader needs at a glance, and never a guess: refused names the
 * file that refused, a panel off its rail says whether it has one at all
 * or is simply waiting on the store key its presence rule reads.
 * @param {Mount} mount
 */
function mountState(mount) {
  if (mount.error) return { tone: "danger", label: `${mount.error.stage} refused` };
  if (mount.present) return { tone: "ok", label: "on a rail" };
  if (mount.panel || mount.frame) return { tone: "outline", label: "waiting on its data" };
  return { tone: "outline", label: "no panel" };
}

/** @param {Mount} mount */
function mountRow(mount) {
  const state = mountState(mount);
  const facts = [`${mount.placement.x} rail, ${mount.placement.y}`];
  if (mount.panel) facts.push(mount.panel.version.slice(0, 8));
  // An added panel is drawn from this version in the frame realm (Phase A item 4).
  if (mount.frame) facts.push(`frame ${mount.frame.version.slice(0, 8)}`);
  if (mount.server) {
    if (mount.server.actions.length > 0) facts.push(`${mount.server.actions.length} action(s)`);
    for (const task of mount.server.background) facts.push(`${task.id} ${task.everyMs / 1000}s`);
  }
  if (mount.reads.length > 0) facts.push(mount.reads.join(" "));
  return el("div", { class: "mount-row", "data-observe-mount": mount.id }, [
    el("div", { class: "row-badges" }, [
      badge(state.tone, state.label),
      mount.running ? badge("accent", "building", { dot: true }) : null,
      mount.source === "installed" ? badge("neutral", `added · ${mount.by}`) : null,
      mount.server ? badge("neutral", "server", { mono: true }) : null,
    ]),
    el("div", { class: "row-title" }, [mount.title]),
    el("div", { class: "row-identity" }, [`${mount.id} · ${facts.join(" · ")}`]),
    mount.error ? el("div", { class: "row-role tone-danger" }, [mount.error.message]) : null,
  ]);
}

/** @param {Preferences["panels"]} panels */
function offNote(panels) {
  if (panels.offReason === "safe-mode")
    return "Off: the app closed twice just after starting, so this launch came up without them - the captain's own and the added ones. The switch is Settings > General > Your panels.";
  return "Off by the switch in Settings > General > Your panels, the captain's own and the added ones. Nothing is compiled, mounted, or loaded.";
}

/**
 * The Panels group, or null when the panels are on and none is mounted.
 * @param {Mount[]} mounts
 * @param {Preferences["panels"] | null} panels
 */
export function renderMounts(mounts, panels) {
  const off = panels !== null && !panels.enabled;
  if (!off && mounts.length === 0) return null;
  return el("div", { "data-observe-group": "personal" }, [
    el("div", { class: "group-label" }, ["Panels"]),
    off && panels ? el("div", { class: "mount-note" }, [offNote(panels)]) : null,
    ...(off ? [] : mounts.map(mountRow)),
  ]);
}
