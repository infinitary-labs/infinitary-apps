import { APP_IDENTITIES } from "@shared/codeNames";

/**
 * What no task may use, whatever the person allowed (docs/computer-use.md,
 * "What is refused by name").
 */

const INFINITARY_APPS = Object.values(APP_IDENTITIES).map(({ bundleId }) => bundleId.toLowerCase());

/** macOS's own questions and its lock screen, by the apps that draw them. */
const SYSTEM_QUESTIONS: ReadonlySet<string> = new Set([
  "com.apple.usernotificationcenter",
  "com.apple.securityagent",
  "com.apple.coreservices.uiagent",
  "com.apple.accessibility.universalaccessauthwarn",
  "com.apple.authorizationhost",
  "com.apple.localauthentication.uiagent",
]);
const LOCK_SCREEN: ReadonlySet<string> = new Set([
  "com.apple.loginwindow",
  "com.apple.screensaver.engine",
]);

/** Infinitary in any flavor or older name, with every helper under its id. */
export function isInfinitaryApp(bundleId: string): boolean {
  const id = bundleId.toLowerCase();
  return INFINITARY_APPS.some((own) => id === own || id.startsWith(`${own}.`));
}

/** Why an app is never used, or undefined when the person's yes decides. */
// i18n-exempt: a refusal the crewmate's command reads, served to a model in English
export function refusedApp(bundleId: string): string | undefined {
  const id = bundleId.toLowerCase();
  if (isInfinitaryApp(id)) return "Infinitary's own windows are never read or used.";
  if (SYSTEM_QUESTIONS.has(id))
    return "macOS's own permission and password questions are the person's to answer.";
  if (LOCK_SCREEN.has(id)) return "The lock screen is never used.";
  return undefined;
}

/** The bundle ids every tool is told to leave alone. */
export const EXCLUDED_APPS: readonly string[] = [
  ...Object.values(APP_IDENTITIES).flatMap(({ bundleId }) => [
    bundleId,
    `${bundleId}.dev`,
    `${bundleId}.helper`,
    `${bundleId}.dev.helper`,
  ]),
  "com.apple.UserNotificationCenter",
  "com.apple.SecurityAgent",
  "com.apple.coreservices.uiagent",
  "com.apple.accessibility.universalAccessAuthWarn",
  "com.apple.loginwindow",
];

const MODIFIERS: Readonly<Record<string, string>> = {
  cmd: "cmd",
  command: "cmd",
  meta: "cmd",
  shift: "shift",
  opt: "option",
  option: "option",
  alt: "option",
  ctrl: "ctrl",
  control: "ctrl",
};
const KEYS = new Set([
  ...["return", "tab", "escape", "space", "delete", "forwarddelete", "home", "end"],
  ...["pageup", "pagedown", "up", "down", "left", "right"],
  ...Array.from({ length: 12 }, (_, at) => `f${at + 1}`),
]);
const KEY_NAMES: Readonly<Record<string, string>> = {
  enter: "return",
  esc: "escape",
  backspace: "delete",
  " ": "space",
};

export type Keys = { key: string; modifiers: string[] };

/** A shortcut such as `cmd+shift+s`, or undefined when it names no key this reads. */
export function readKeys(text: string): Keys | undefined {
  const parts = text
    .trim()
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const last = parts.pop() ?? "";
  const key = KEY_NAMES[last] ?? last;
  // One printable character, or a key with a name.
  if (!KEYS.has(key) && !/^[!-~]$/.test(key)) return undefined;
  const modifiers: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (!modifier) return undefined;
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  return { key, modifiers };
}

/**
 * Why a shortcut is never pressed: it reads the clipboard, pictures the
 * screen, or leaves the app for another one or for the system.
 */
// i18n-exempt: a refusal the crewmate's command reads, served to a model in English
export function refusedKeys({ key, modifiers }: Keys): string | undefined {
  const cmd = modifiers.includes("cmd");
  const ctrl = modifiers.includes("ctrl");
  const shift = modifiers.includes("shift");
  const option = modifiers.includes("option");
  if (cmd && key === "v")
    return "Pasting would read the person's clipboard. Put the words in with fill or type.";
  if (cmd && shift && ["3", "4", "5", "6", "#", "$", "%", "^"].includes(key))
    return "That shortcut pictures the screen. Use screenshot, which takes the app's window alone.";
  if (
    (cmd && ["tab", "space"].includes(key)) ||
    (ctrl && ["up", "down", "left", "right", "space"].includes(key)) ||
    (ctrl && /^(?:f\d+|[1-9])$/.test(key)) ||
    (cmd && option && ["escape", "d", "space", "f5"].includes(key)) ||
    (cmd && ctrl && key === "q") ||
    (cmd && shift && key === "q") ||
    ["f3", "f4", "f11", "f12"].includes(key)
  )
    return "That shortcut belongs to macOS, not to the app.";
  return undefined;
}

/** An app menu's own Paste reads the clipboard as its shortcut does. */
export function pastes(path: readonly string[]): boolean {
  return /^paste\b/i.test(path.at(-1)?.trim() ?? "");
}
