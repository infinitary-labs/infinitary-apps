import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The home's settings file: one JSON object in its data folder that the
 * person writes and the app only reads, for a setting with no control in
 * the app (docs/orchestrator-contract.md, "The first mate's effort", and
 * docs/programs.md, "Bounds").
 */
export const HOME_SETTINGS_FILE = "settings.json";

/** The file's path, with its keys, none when there is no file, or why it cannot be used. */
export type HomeSettingsRead = { readonly file: string } & (
  | { readonly values: Record<string, unknown> }
  | { readonly problem: string }
);

export function readHomeSettingsFile(userData: string): HomeSettingsRead {
  const file = join(userData, HOME_SETTINGS_FILE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === "ENOENT") return { file, values: {} };
    // i18n-exempt: a line for the app's log
    return { file, problem: `could not read ${file}: ${String(caught)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // i18n-exempt: a line for the app's log
    return { file, problem: `${file} is not JSON` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    // i18n-exempt: a line for the app's log
    return { file, problem: `${file} is not one JSON object` };
  }
  return { file, values: parsed as Record<string, unknown> };
}
