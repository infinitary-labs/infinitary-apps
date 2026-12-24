import { readFileSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";

/**
 * The settings file a run names (`<app> run --settings <file>`, docs/run.md;
 * INF-1228's approved plan, piece 4): one JSON object. Its `path` lists the
 * folders where programs are, in the order they are searched; with it, the
 * run asks no login shell where programs are - nobody may be logged in to
 * answer - and every child the core starts searches these folders first
 * (`configureSettingsPath`, src/core/hostEnv.ts). Its `port` is the one
 * devices reach this copy at, so a second copy on the same computer, in
 * another account or data folder, listens beside the first (issue #853;
 * docs/devices.md, "Two copies on one computer"). Whatever starts the
 * command owns the file, as it owns when and as whom the command runs.
 */

export type RunSettings = { path?: readonly string[]; port?: number };

/**
 * The ports a file may name: none a system keeps for itself (below 1024,
 * which only an administrator may listen on), up to the last there is.
 */
export const SETTINGS_PORT_MIN = 1024;
export const SETTINGS_PORT_MAX = 65_535;

/** The settings, or why the file cannot be used, with the file's full path either way. */
export type RunSettingsReading =
  | { ok: true; file: string; settings: RunSettings }
  | { ok: false; file: string; reason: string };

/** The settings a file may hold; any other name is a mistake, never ignored. */
const KNOWN = new Set(["path", "port"]);

/**
 * Reads the file `file` names, relative to `cwd` when it is not a full path.
 * Each reason is part of one sentence that names the file (`RUN_WORDS.settings`).
 */
export function readRunSettings(file: string, cwd: string = process.cwd()): RunSettingsReading {
  const full = resolve(cwd, file);
  const refuse = (reason: string): RunSettingsReading => ({ ok: false, file: full, reason });
  let text: string;
  try {
    text = readFileSync(full, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return refuse("there is no file there");
    if (code === "EACCES" || code === "EPERM") return refuse("this user may not read it");
    if (code === "EISDIR") return refuse("it is a folder, not a file");
    return refuse(`it could not be read (${code ?? String(error)})`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return refuse(`it is not JSON (${(error as Error).message})`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refuse(
      `it must hold one object, such as { "path": ["/usr/bin", "/bin"] } or { "port": 47633 }`,
    );
  }
  const unknown = Object.keys(value).find((key) => !KNOWN.has(key));
  if (unknown !== undefined) {
    return refuse(`it holds a setting Infinitary does not know, "${unknown}"`);
  }
  const { path, port } = value as { path?: unknown; port?: unknown };
  if (path === undefined && port === undefined) return refuse(`it names neither "path" nor "port"`);
  const settings: { path?: string[]; port?: number } = {};
  if (path !== undefined) {
    if (!Array.isArray(path) || path.some((entry) => typeof entry !== "string")) {
      return refuse(`"path" must be a list of folders`);
    }
    for (const entry of path as string[]) {
      if (entry.includes(delimiter)) {
        return refuse(
          `"${entry}" in "path" holds "${delimiter}", so it names more than one folder`,
        );
      }
      if (!isAbsolute(entry)) {
        return refuse(`"${entry}" in "path" is not a full folder path, such as /opt/homebrew/bin`);
      }
    }
    settings.path = path as string[];
  }
  if (port !== undefined) {
    if (
      typeof port !== "number" ||
      !Number.isInteger(port) ||
      port < SETTINGS_PORT_MIN ||
      port > SETTINGS_PORT_MAX
    ) {
      return refuse(
        // A port is an identifier, written whole without grouping (1024, never 1,024).
        m.runSettingsPort({
          min: formatNumber(SETTINGS_PORT_MIN, { useGrouping: false }),
          max: formatNumber(SETTINGS_PORT_MAX, { useGrouping: false }),
        }),
      );
    }
    settings.port = port;
  }
  return { ok: true, file: full, settings };
}
