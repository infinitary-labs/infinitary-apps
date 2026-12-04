/**
 * Minting a Claude setup token for the pool without a person pasting it
 * (docs/agent-authentication.md). This module holds everything that is not a
 * child process: finding the token in what the client printed, keeping it in
 * a file only its owner can read, and naming that file in a run's settings
 * file. The program that drives `claude setup-token` is
 * `scripts/mint-setup-token.ts`; a test hands `mintAccount` a fake source.
 *
 * The token goes from the source to one file. It is never printed, never in
 * an argument list, and never in an error: nothing here puts what the client
 * printed in a message.
 */

import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** What drives the client: the real one runs `claude setup-token`, a test's answers. */
export type TokenSource = {
  /** Resolves with the token once the person has signed in; `onUrl` gets the sign-in address as soon as the client prints it. */
  mint(handlers: { onUrl: (url: string) => void }): Promise<string>;
};

/** What a mint failed on, so a caller can say it in its own words without reading the message. */
export type MintFailure = "name" | "token" | "write" | "client" | "timeout" | "ended" | "other";

/** A failure that says only what failed, never what the client printed. */
export class MintError extends Error {
  readonly kind: MintFailure;
  constructor(message: string, kind: MintFailure = "other") {
    super(message);
    this.kind = kind;
  }
}

// The two shapes below are claudeSetupToken.ts's, copied because a script runs under plain node.
const TOKEN_SHAPE = /^[A-Za-z0-9._~+/=-]{20,2048}$/;
const PRINTED_TOKEN = /sk-ant-oat01-[A-Za-z0-9_-]{20,}(\s?)/;
const ACCOUNT_NAME = /^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes are control characters.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** What the client printed with its terminal escapes and carriage returns taken out. */
export function plainText(printed: string): string {
  return printed.replace(ANSI, "").replace(/\r/g, "");
}

/**
 * The first whole token in what the client printed, or undefined when it has
 * not printed one. A token counts once whitespace follows it, or once the
 * output has ended (`ended`): a token still being printed is never returned cut short.
 */
export function findPrintedToken(printed: string, ended = false): string | undefined {
  const match = PRINTED_TOKEN.exec(plainText(printed));
  return match && (ended || match[1] !== "") ? match[0].trimEnd() : undefined;
}

/** The first https address in what the client printed: the page the person signs in on. */
export function findSignInUrl(printed: string): string | undefined {
  return /https:\/\/[^\s"'<>\u001b]+/.exec(plainText(printed))?.[0];
}

/** A token's stand-in for a log: equal tokens, equal digests, nothing of the value. */
export function tokenDigest(token: string): string {
  return createHash("sha256").update(`setup-token\0${token}`).digest("hex").slice(0, 16);
}

/** Whether a value is one setup token, by the shape the app reads a token file by (`parseSetupToken`). */
export function isSetupTokenShape(token: string): boolean {
  return TOKEN_SHAPE.test(token);
}

export function checkAccountName(account: string): void {
  if (!ACCOUNT_NAME.test(account)) {
    throw new MintError(
      "the account name must be 1 to 128 letters, digits and . _ @ + - characters, starting with a letter or digit",
      "name",
    );
  }
}

/** Writes the file beside its final name, then renames it in: no reader ever sees a half-written token. */
export async function writePrivate(file: string, text: string): Promise<void> {
  const staging = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(staging, text, { mode: 0o600, flag: "wx" });
    await chmod(staging, 0o600);
    await rename(staging, file);
  } catch {
    await rm(staging, { force: true });
    throw new MintError(`could not write ${file}`, "write");
  }
}

/** Keeps the token in `<poolDir>/<account>.token`, mode 600 in a folder of mode 700; returns the file. */
export async function storeToken(poolDir: string, account: string, token: string): Promise<string> {
  checkAccountName(account);
  if (!TOKEN_SHAPE.test(token)) throw new MintError("the client printed no usable token", "token");
  await mkdir(poolDir, { recursive: true, mode: 0o700 });
  const file = join(poolDir, `${account}.token`);
  await writePrivate(file, `${token}\n`);
  return file;
}

/**
 * Names the token's file in a run's settings file (`claudeTokenPool`), adding
 * the account or replacing its file. The entry holds the path, never the
 * token (docs/run.md); a settings file that names a token program instead is
 * left alone, since a run names the program or the pool and never both.
 */
export async function addPoolEntry(settingsFile: string, account: string, tokenFile: string): Promise<void> {
  let settings: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await readFile(settingsFile, "utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    settings = parsed as Record<string, unknown>;
  } catch {
    throw new MintError(`${settingsFile} is not a readable settings file (one JSON object)`);
  }
  if (settings.claudeSetupTokenCommand !== undefined) {
    throw new MintError("the settings file names claudeSetupTokenCommand; a run names that or a token pool, never both");
  }
  const pool = (settings.claudeTokenPool ?? {}) as { tokens?: { account: string; file: string }[] };
  const tokens = (pool.tokens ?? []).filter((entry) => entry.account !== account);
  settings.claudeTokenPool = { ...pool, tokens: [...tokens, { account, file: tokenFile }] };
  await writePrivate(settingsFile, `${JSON.stringify(settings, null, 2)}\n`);
}

export type MintRequest = {
  account: string;
  poolDir: string;
  /** A run's settings file to add the pool entry to; without one the entry is only printed. */
  settingsFile?: string;
  source: TokenSource;
  /** Where progress lines go; they never hold a token. */
  log: (line: string) => void;
};

export type MintResult = { account: string; file: string; digest: string };

/** Signs one account in through the source and keeps its token for the pool. */
export async function mintAccount(request: MintRequest): Promise<MintResult> {
  checkAccountName(request.account);
  request.log(`minting a setup token for ${request.account}`);
  const token = await request.source.mint({
    onUrl: (url) => request.log(`sign in at: ${url}`),
  });
  const file = await storeToken(request.poolDir, request.account, token);
  if (request.settingsFile) await addPoolEntry(request.settingsFile, request.account, file);
  const digest = tokenDigest(token);
  request.log(`kept ${request.account}'s token in ${file} (digest ${digest})`);
  if (!request.settingsFile) {
    request.log(`add to claudeTokenPool.tokens: ${JSON.stringify({ account: request.account, file })}`);
  }
  return { account: request.account, file, digest };
}
