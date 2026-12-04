/**
 * Keeping Claude setup tokens in the folder the app reads on its own, with no
 * Infinitary window (docs/agent-authentication.md, "Runbook: a first mate
 * keeps the tokens"). This module holds everything but the command line
 * (`scripts/claude-token.ts`): adding, listing, checking and removing a token
 * file in the folder, and sending one to another computer over ssh.
 *
 * The name check, the token check and the atomic mode 600 write are
 * `scripts/setup-token-mint.ts`'s, the same ones the guided mint uses. The
 * listing follows the app's own rules (`scanTokenFolder`,
 * `src/core/claude/claudeTokenFolder.ts`); that file cannot load under plain
 * node, so `tests/setup-token-folder.test.ts` holds the two to the same
 * answers.
 *
 * A token's value goes from stdin or a file to a file, or to ssh's standard
 * input. It is never in an argument list, a message or a log: everything
 * printed here names an account and a 16-digit fingerprint.
 */

import { spawn } from "node:child_process";
import { chmod, lstat, readdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  checkAccountName,
  isSetupTokenShape,
  MintError,
  storeToken,
  tokenDigest,
} from "./setup-token-mint.ts";

/** The folder the app reads when no run's settings file names another (`DEFAULT_TOKEN_FOLDER_PARTS`). */
export function defaultTokenFolder(home: string = homedir()): string {
  return join(home, ".config", "claude-tokens");
}

/** How long the app keeps a pick before it lists the folder again (`SETUP_TOKEN_CACHE_MS`). */
export const PICKUP_SECONDS = 30;

const TOKEN_FILE = /^([^.][^/\\]*)\.token$/;

export type FolderEntry = {
  account: string;
  /** Whether the app would use the file: a plain file of this user's, mode 600, holding one token. */
  usable: boolean;
  digest?: string;
  /** Why the file is passed over, in plain words. */
  problem?: string;
};

/** The token files in a folder in name order, each read only to be checked and fingerprinted. */
export async function listFolder(
  folder: string,
  uid: number | undefined = process.getuid?.(),
): Promise<FolderEntry[]> {
  let names: string[];
  try {
    names = (await readdir(folder)).sort();
  } catch {
    return [];
  }
  const entries: FolderEntry[] = [];
  for (const name of names) {
    const account = TOKEN_FILE.exec(name)?.[1];
    if (account === undefined) continue;
    const file = join(folder, name);
    try {
      const info = await lstat(file);
      if (info.isSymbolicLink()) {
        entries.push({ account, usable: false, problem: "it is a link" });
      } else if (!info.isFile()) {
        entries.push({ account, usable: false, problem: "it is not a plain file" });
      } else if (uid !== undefined && info.uid !== uid) {
        entries.push({ account, usable: false, problem: "it is owned by someone else" });
      } else if ((info.mode & 0o077) !== 0) {
        entries.push({ account, usable: false, problem: "it is readable by others (chmod 600)" });
      } else {
        const token = (await readFile(file, "utf8")).trim();
        if (isSetupTokenShape(token)) entries.push({ account, usable: true, digest: tokenDigest(token) });
        else entries.push({ account, usable: false, problem: "it holds no setup token" });
      }
    } catch {
      entries.push({ account, usable: false, problem: "it could not be read" });
    }
  }
  return entries;
}

/** The one token in what was read, or an error that says what is wrong with it and never shows it. */
export function readOneToken(text: string): string {
  const token = text.trim();
  if (token === "") throw new MintError("no token was given", "token");
  if (/\s/.test(token)) throw new MintError("the input holds more than one word; give one token and nothing else", "token");
  if (!isSetupTokenShape(token)) throw new MintError("the input is not a setup token", "token");
  return token;
}

export type AddResult = { account: string; file: string; digest: string; change: "added" | "replaced" | "unchanged" };

/** Keeps one token as `<folder>/<account>.token`, mode 600, renamed into place; says whether it changed anything. */
export async function addToken(folder: string, account: string, text: string): Promise<AddResult> {
  checkAccountName(account);
  const token = readOneToken(text);
  const file = join(folder, `${account}.token`);
  let before: string | undefined;
  try {
    const info = await lstat(file);
    if (info.isFile() && !info.isSymbolicLink()) before = (await readFile(file, "utf8")).trim();
    else before = "";
  } catch {
    before = undefined;
  }
  if (before === token) {
    await chmod(file, 0o600);
    return { account, file, digest: tokenDigest(token), change: "unchanged" };
  }
  await storeToken(folder, account, token);
  return { account, file, digest: tokenDigest(token), change: before === undefined ? "added" : "replaced" };
}

/** Deletes `<folder>/<account>.token` (only that name, only a file or link of that name); returns whether one was there. */
export async function removeToken(folder: string, account: string): Promise<boolean> {
  checkAccountName(account);
  const file = join(folder, `${account}.token`);
  try {
    await lstat(file);
  } catch {
    return false;
  }
  await rm(file, { force: true });
  return true;
}

export type Pickup = {
  /** Whether the app will use the file once it lists the folder. */
  willPickUp: boolean;
  /** Plain lines: what holds, what does not, what to do. */
  lines: string[];
};

export type PickupDeps = {
  home?: string;
  /** Whether the app's process runs here: undefined when it cannot be told. */
  appRunning?: () => Promise<boolean | undefined>;
};

/** What a run's settings file in the setup folder says wins over the token folder, or "" when none does. */
async function settingsOverride(home: string): Promise<string> {
  for (const file of [join(home, ".infinitary-setup", "run-settings.json")]) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      if (parsed.claudeSetupTokenCommand !== undefined) return `${file} names claudeSetupTokenCommand`;
      if (parsed.claudeTokenPool !== undefined) return `${file} names a claudeTokenPool`;
    } catch {
      // No such file, or not a settings file: it overrides nothing we can see.
    }
  }
  return "";
}

/** Whether the running app on this computer will pick `account`'s token up, and what stops it. */
export async function checkPickup(folder: string, account: string, deps: PickupDeps = {}): Promise<Pickup> {
  checkAccountName(account);
  const home = deps.home ?? homedir();
  const entries = await listFolder(folder);
  const mine = entries.find((entry) => entry.account === account);
  const lines: string[] = [];
  if (!mine) return { willPickUp: false, lines: [`${account}: there is no ${account}.token in ${folder}`] };
  if (!mine.usable) {
    return { willPickUp: false, lines: [`${account}: passed over, ${mine.problem}`] };
  }
  let willPickUp = true;
  lines.push(`${account}: usable, fingerprint ${mine.digest}`);
  if (folder !== defaultTokenFolder(home)) {
    willPickUp = false;
    lines.push(`not used unless the app's run settings name claudeTokenFolder as ${folder}; it reads ${defaultTokenFolder(home)} otherwise`);
  }
  const override = await settingsOverride(home);
  if (override) {
    willPickUp = false;
    lines.push(`not used: ${override}, and a run's token program or pool comes before this folder`);
  }
  const first = entries.find((entry) => entry.usable);
  if (first && first.account !== account) {
    lines.push(`${first.account} is tried first (name order, unless one is pinned in Settings); ${account} serves when it fails`);
  }
  const running = await deps.appRunning?.();
  if (running === true) lines.push(`Infinitary is running here and lists the folder within ${PICKUP_SECONDS} seconds`);
  else if (running === false) lines.push("Infinitary is not running here; it reads the folder when it starts");
  return { willPickUp, lines };
}

/** Best effort: whether a process named Infinitary runs, by `pgrep`; undefined where that cannot be asked. */
export function appRunningHere(): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    const child = spawn("pgrep", ["-x", "Infinitary"], { stdio: "ignore" });
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => resolve(code === 0 ? true : code === 1 ? false : undefined));
  });
}

// --- Sending a token to another computer.

/** What runs ssh: the host's remote command and the bytes for its standard input; a test hands a stand-in. */
export type RunSsh = (
  args: readonly string[],
  stdin: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const realSsh: RunSsh = (args, stdin) =>
  new Promise((resolve) => {
    const child = spawn("ssh", [...args], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", () => resolve({ code: 255, stdout, stderr: `${stderr}ssh could not start` }));
    child.on("close", (code) => resolve({ code: code ?? 255, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });

/** One host as ssh takes it (`name` or `user@name`): no option, no space, no shell character. */
export function checkHost(host: string): void {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._@:-]*$/.test(host) || host.length > 255) {
    throw new MintError(`${JSON.stringify(host)} is not a host name ssh can take (name or user@name)`);
  }
}

function sq(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * The program the other computer runs. It holds no token and no account: it
 * reads the account on its first input line and the token on its second, and
 * checks both the way this side does before it writes anything. A folder
 * path is the only thing put in the command, and it is quoted.
 */
export function remoteWriter(folder: string | undefined): string {
  const dir = folder === undefined ? '"$HOME/.config/claude-tokens"' : sq(folder);
  const script = `
set -eu
umask 077
dir=${dir}
IFS= read -r account || { echo 'FAIL no account arrived'; exit 1; }
IFS= read -r token || true
printf '%s' "$account" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$' || { echo 'FAIL the account name is not valid'; exit 1; }
printf '%s' "$token" | grep -Eq '^[A-Za-z0-9._~+/=-]{20,}$' || { echo 'FAIL the value is not a setup token'; exit 1; }
[ "$(printf '%s' "$token" | wc -c)" -le 2048 ] || { echo 'FAIL the value is not a setup token'; exit 1; }
mkdir -p "$dir"
[ "$(stat -c '%a' "$dir" 2>/dev/null || stat -f '%Lp' "$dir")" = 700 ] || chmod 700 "$dir" 2>/dev/null || true
f="$dir/$account.token"
tmp="$f.$$.tmp"
trap 'rm -f "$tmp"' EXIT
printf '%s\\n' "$token" > "$tmp"
chmod 600 "$tmp"
if [ -f "$f" ] && [ ! -L "$f" ] && cmp -s "$tmp" "$f"; then
  chmod 600 "$f"; echo UNCHANGED
else
  mv "$tmp" "$f"; echo WROTE
fi
echo "MODE $(stat -c '%a' "$f" 2>/dev/null || stat -f '%Lp' "$f")"
echo "FOLDER $dir"
for s in "$HOME/.infinitary-setup/run-settings.json"; do
  if [ -f "$s" ] && grep -Eq 'claudeTokenPool|claudeSetupTokenCommand' "$s"; then echo "OVERRIDE $s"; fi
done
if pgrep -x Infinitary >/dev/null 2>&1; then echo RUNNING; else echo STOPPED; fi
`;
  return `sh -c ${sq(script)}`;
}

export type SendResult = {
  host: string;
  ok: boolean;
  /** Plain lines for a person: never a value. */
  lines: string[];
};

export type SendOptions = {
  sshOptions?: readonly string[];
  /** The folder on the other computer; its default is `~/.config/claude-tokens`. */
  remoteFolder?: string;
  run?: RunSsh;
};

/** Sends one account's token to a host over ssh's standard input and reports what the host did. */
export async function sendToken(
  host: string,
  account: string,
  token: string,
  options: SendOptions = {},
): Promise<SendResult> {
  checkHost(host);
  checkAccountName(account);
  const value = readOneToken(token);
  if (options.remoteFolder !== undefined && !options.remoteFolder.startsWith("/")) {
    throw new MintError("the folder on the other computer must be a full path");
  }
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    ...(options.sshOptions ?? []),
    host,
    remoteWriter(options.remoteFolder),
  ];
  const { code, stdout } = await (options.run ?? realSsh)(args, `${account}\n${value}\n`);
  const said = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [key, ...rest] = line.trim().split(" ");
    if (key) said.set(key, rest.join(" "));
  }
  const digest = tokenDigest(value);
  if (said.has("FAIL")) return { host, ok: false, lines: [`${host}: refused: ${said.get("FAIL")}`] };
  const wrote = said.has("WROTE") ? "written" : said.has("UNCHANGED") ? "already there, unchanged" : "";
  if (code !== 0 || wrote === "" || said.get("MODE") !== "600") {
    // ssh's own error text can name keys and hosts but never the value, which only went to its input.
    return { host, ok: false, lines: [`${host}: the token was not confirmed (ssh exit ${code})`] };
  }
  const lines = [`${host}: ${account} ${wrote}, mode 600, fingerprint ${digest}, in ${said.get("FOLDER")}`];
  let ok = true;
  if (said.has("OVERRIDE")) {
    ok = false;
    lines.push(`${host}: not used yet: ${said.get("OVERRIDE")} names a claudeTokenPool or claudeSetupTokenCommand, which comes before the folder`);
  } else if (said.has("RUNNING")) {
    lines.push(`${host}: Infinitary is running and lists the folder within ${PICKUP_SECONDS} seconds`);
  } else {
    lines.push(`${host}: Infinitary is not running there; it reads the folder when it starts`);
  }
  return { host, ok, lines };
}
