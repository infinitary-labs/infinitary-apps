/**
 * KEEP CLAUDE SETUP TOKENS IN THE APP'S TOKEN FOLDER FROM A SHELL.
 *
 *   node scripts/claude-token.ts add <account> [--file <path>]      (token on stdin)
 *   node scripts/claude-token.ts list
 *   node scripts/claude-token.ts check <account>
 *   node scripts/claude-token.ts remove <account>
 *   node scripts/claude-token.ts send (<account> | --all) --to <host> [--to <host> ...]
 *
 * The folder is `~/.config/claude-tokens` unless `--folder` names another
 * (`docs/claude-client.md`, "A folder of setup tokens"). A token comes from
 * stdin or a file, never an argument; it is written as `<account>.token`, mode
 * 600, renamed into place, and what is printed is the account and a 16-digit
 * fingerprint, never the value. `send` writes the same file on another
 * computer over ssh, the token on ssh's standard input.
 * docs/agent-authentication.md is the runbook. It starts no sign-in and runs no
 * client. Exit 0 when done, 1 when refused or failed, 2 for a bad argument.
 */

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  addToken,
  appRunningHere,
  checkPickup,
  defaultTokenFolder,
  listFolder,
  PICKUP_SECONDS,
  type RunSsh,
  removeToken,
  sendToken,
} from "./setup-token-folder.ts";
import { checkAccountName, MintError } from "./setup-token-mint.ts";

export const USAGE = `claude-token: keep Claude setup tokens in the app's token folder, with no Infinitary window

  add <account>            keep the token read from stdin (or --file) as <account>.token, mode 600
  list                     every token file with its fingerprint and whether the app would use it
  check <account>          whether the running app will pick that token up, and what stops it
  remove <account>         delete <account>.token
  send <account> --to HOST copy that token to HOST's folder over ssh (repeat --to; --all sends every usable token)

  --folder <path>          the token folder (default ~/.config/claude-tokens, a full path)
  --file <path>            add: read the token from this file instead of stdin
  --to <host>              send: a tailnet name or user@name, reached with ssh keys already here
  --remote-folder <path>   send: the folder on HOST (default ~/.config/claude-tokens)
  --ssh-option <opt>       send: an extra ssh -o option
  --all                    send: every usable token in the folder
  --help                   this text

A token is never an argument and never printed; lines show the account and a fingerprint.
Exit 0 done, 1 refused or failed, 2 bad argument.
`;

export type Io = {
  stdin: () => Promise<string>;
  stdinIsTerminal: () => boolean;
  out: (line: string) => void;
  err: (line: string) => void;
  /** A stand-in for ssh in tests. */
  ssh?: RunSsh;
  /** A stand-in for asking whether the app runs here. */
  appRunning?: () => Promise<boolean | undefined>;
  home?: string;
};

export const realIo: Io = {
  stdin: async () => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += (chunk as Buffer).length;
      if (size > 16 * 1024) throw new MintError("the input is far longer than a token", "token");
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  },
  stdinIsTerminal: () => process.stdin.isTTY === true,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

export async function main(argv: readonly string[], io: Io = realIo): Promise<number> {
  let parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>;
  try {
    parsed = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch {
    io.err(USAGE);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, account, ...extra] = positionals;
  if (values.help) {
    io.err(USAGE);
    return 0;
  }
  const folder = values.folder ?? defaultTokenFolder(io.home);
  if (!folder.startsWith("/") || extra.length > 0) {
    io.err(USAGE);
    return 2;
  }
  try {
    switch (command) {
      case "add":
        return await add(folder, account, values.file, io);
      case "list":
        return account === undefined ? await list(folder, io) : usage(io);
      case "check":
        return account === undefined ? usage(io) : await check(folder, account, io);
      case "remove":
        return account === undefined ? usage(io) : await remove(folder, account, io);
      case "send":
        return await send(folder, account, values, io);
      default:
        return usage(io);
    }
  } catch (error) {
    // A MintError says only what failed; anything else is reported without its text, which could carry a path or a value.
    io.err(`claude-token: ${error instanceof MintError ? error.message : "failed"}`);
    return 1;
  }
}

const OPTIONS = {
  folder: { type: "string" },
  file: { type: "string" },
  to: { type: "string", multiple: true },
  "remote-folder": { type: "string" },
  "ssh-option": { type: "string", multiple: true },
  all: { type: "boolean" },
  help: { type: "boolean" },
} as const;

function usage(io: Io): number {
  io.err(USAGE);
  return 2;
}

async function add(folder: string, account: string | undefined, file: string | undefined, io: Io): Promise<number> {
  if (account === undefined) return usage(io);
  checkAccountName(account);
  let text: string;
  if (file !== undefined) {
    if (!file.startsWith("/")) return usage(io);
    try {
      text = await readFile(file, "utf8");
    } catch {
      throw new MintError(`could not read ${file}`);
    }
  } else {
    if (io.stdinIsTerminal()) {
      throw new MintError("give the token on standard input (a pipe or <file), or with --file; it is never typed as an argument");
    }
    text = await io.stdin();
  }
  const result = await addToken(folder, account, text);
  io.out(`${result.account}: ${result.change}, mode 600, fingerprint ${result.digest}, in ${folder}`);
  const pickup = await checkPickup(folder, account, {
    ...(io.home ? { home: io.home } : {}),
    appRunning: io.appRunning ?? appRunningHere,
  });
  for (const line of pickup.lines.slice(1)) io.out(line);
  io.out(
    pickup.willPickUp
      ? `the app uses it within ${PICKUP_SECONDS} seconds of listing the folder`
      : "the app will not use it yet (see above)",
  );
  return 0;
}

async function list(folder: string, io: Io): Promise<number> {
  const entries = await listFolder(folder);
  io.out(`folder: ${folder}`);
  if (entries.length === 0) io.out("no token files");
  for (const entry of entries) {
    io.out(
      entry.usable
        ? `${entry.account}: usable, fingerprint ${entry.digest}`
        : `${entry.account}: passed over, ${entry.problem}`,
    );
  }
  return 0;
}

async function check(folder: string, account: string, io: Io): Promise<number> {
  const pickup = await checkPickup(folder, account, {
    ...(io.home ? { home: io.home } : {}),
    appRunning: io.appRunning ?? appRunningHere,
  });
  for (const line of pickup.lines) io.out(line);
  io.out(pickup.willPickUp ? "picked up: yes" : "picked up: no");
  return pickup.willPickUp ? 0 : 1;
}

async function remove(folder: string, account: string, io: Io): Promise<number> {
  const had = await removeToken(folder, account);
  io.out(had ? `${account}: removed from ${folder}` : `${account}: there was no ${account}.token in ${folder}`);
  return had ? 0 : 1;
}

async function send(
  folder: string,
  account: string | undefined,
  values: { to?: string[] | undefined; all?: boolean | undefined; "remote-folder"?: string | undefined; "ssh-option"?: string[] | undefined },
  io: Io,
): Promise<number> {
  const hosts = values.to ?? [];
  if (hosts.length === 0 || (account === undefined) === (values.all !== true)) return usage(io);
  const usable = (await listFolder(folder)).filter((entry) => entry.usable);
  const accounts = values.all === true ? usable.map((entry) => entry.account) : [account as string];
  if (accounts.length === 0) throw new MintError(`${folder} holds no usable token to send`);
  let failed = false;
  for (const name of accounts) {
    checkAccountName(name);
    if (!usable.some((entry) => entry.account === name)) {
      io.err(`${name}: not sent, it is not a usable token in ${folder}`);
      failed = true;
      continue;
    }
    const token = await readFile(`${folder}/${name}.token`, "utf8");
    for (const host of hosts) {
      const result = await sendToken(host, name, token, {
        ...(values["ssh-option"] ? { sshOptions: values["ssh-option"].flatMap((option) => ["-o", option]) } : {}),
        ...(values["remote-folder"] ? { remoteFolder: values["remote-folder"] } : {}),
        ...(io.ssh ? { run: io.ssh } : {}),
      });
      for (const line of result.lines) (result.ok ? io.out : io.err)(line);
      if (!result.ok) failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.exitCode = await main(process.argv.slice(2));
}
