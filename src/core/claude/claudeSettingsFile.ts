import { lstat, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, Settings } from "@anthropic-ai/claude-agent-sdk";
import { processAlive } from "../helper/lock";

/** Each file's own folder in the temporary folder: this, the app's process number, a random name. */
const FOLDER = "infinitary-claude-settings-";
const ENV_FOLDER = "infinitary-claude-env-";

/** The flag settings of one client start, as its query takes them. */
export type HandedSettings = {
  settings: string | Settings;
  /** Every start calls it, once its client has ended or if none starts. */
  remove: () => Promise<void>;
};

/** The `CLAUDE_ENV_FILE` script of one Windows coding client start. */
export type HandedWindowsShellEnv = {
  file: string;
  /** Every start calls it, once its client has ended or if none starts. */
  remove: () => Promise<void>;
};

/**
 * How a client start takes its flag settings. Settings that name environment
 * variables, which only a client whose own configuration file would replace
 * them has (`carriedAccess`), go in a file of mode 0600 named by its path;
 * others go as they are.
 *
 * The clients measured (2.1.234 and 2.1.358) read the file once, at their
 * start. It stays for their whole run so that a client which reads it again
 * finds it.
 */
export async function handedSettings(settings: Options["settings"] = {}): Promise<HandedSettings> {
  if (typeof settings === "string" || !settings.env) return { settings, remove: async () => {} };
  await removeLeftFolders(FOLDER);
  const folder = await mkdtemp(join(tmpdir(), `${FOLDER}${process.pid}-`));
  const file = join(folder, "settings.json");
  try {
    await writeFile(file, JSON.stringify(settings), { mode: 0o600 });
  } catch (caught) {
    await remove(folder);
    throw caught;
  }
  return { settings: file, remove: () => remove(folder) };
}

function shellQuotePath(path: string): string {
  return `'${path.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`;
}

/**
 * Reads an environment variable case-insensitively on Windows using the same
 * code-unit-first winner order as `buildWindowsEnvBlock` and Node's
 * `child_process.spawn`, trimming blank values to `undefined`.
 */
export function windowsEnvValue(
  env: NodeJS.ProcessEnv | undefined,
  name: string,
): string | undefined {
  if (!env) return undefined;
  const target = name.toUpperCase();
  const winner = Object.entries(env)
    .filter(
      (pair): pair is [string, string] => pair[1] !== undefined && pair[0].toUpperCase() === target,
    )
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))[0];
  const trimmed = winner?.[1].trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Windows: non-container Claude coding sessions run without
 * `CLAUDE_CODE_SHELL_PREFIX` (issue 2715), so the client runs this app-owned
 * `CLAUDE_ENV_FILE` script before each shell command in the same shell without
 * altering the command text seen by permission checks. It gives every command
 * an empty stdin, unsets gateway keys when the session carries one, and
 * sources any pre-existing user `CLAUDE_ENV_FILE` if readable.
 *
 * Kept in the app's own temporary folder outside every task's folders, with
 * mode 0600, and removed when the client ends.
 */
export async function handedWindowsShellEnv(input: {
  unsetGatewayKeys: boolean;
  existingEnvFile?: string;
}): Promise<HandedWindowsShellEnv> {
  await removeLeftFolders(ENV_FOLDER);
  const folder = await mkdtemp(join(tmpdir(), `${ENV_FOLDER}${process.pid}-`));
  const file = join(folder, "env.sh");
  // i18n-exempt: shell env script lines, never shown to a person
  const lines = ["exec </dev/null"];
  if (input.unsetGatewayKeys) {
    // i18n-exempt: shell env script line, never shown to a person
    lines.push("unset ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY");
  }
  if (input.existingEnvFile) {
    const quoted = shellQuotePath(input.existingEnvFile);
    // i18n-exempt: shell env script line, never shown to a person
    lines.push(`if [ -r ${quoted} ]; then . ${quoted}; fi`);
  }
  try {
    await writeFile(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  } catch (caught) {
    await remove(folder);
    throw caught;
  }
  return { file, remove: () => remove(folder) };
}

/**
 * Removes what an app that stopped before its clients ended left behind. The
 * temporary folder can be one all users share, where another user's folder is
 * for that user's app to remove.
 */
async function removeLeftFolders(prefix: string): Promise<void> {
  const user = process.getuid?.();
  const names = await readdir(tmpdir()).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(prefix)) return;
      const pid = Number.parseInt(name.slice(prefix.length), 10);
      if (!(pid > 0) || processAlive(pid)) return;
      const folder = join(tmpdir(), name);
      const owner = await lstat(folder).catch(() => undefined);
      if (user === undefined || owner?.uid === user) await remove(folder);
    }),
  );
}

/** A folder that cannot be removed now is left for a later start. */
async function remove(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true }).catch(() => {});
}
