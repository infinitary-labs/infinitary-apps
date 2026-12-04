import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ClaudeTokenChange,
  ClaudeTokenChanged,
  ClaudeTokenFolderView,
  ClaudeTokenMint,
  ClaudeTokenMintAnswer,
  ClaudeTokenMintRequest,
} from "@shared/claudeTokenFolder";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { primeClaudeExecutable } from "./claudeCli";
import {
  claudeTokenFolder,
  configureClaudeTokenPin,
  defaultTokenFolder,
  describeTokenFolder,
  forgetTokenFolderPick,
  makeTokenFilePrivate,
  scanTokenFolder,
} from "./claudeTokenFolder";
import { type MintDeps, TokenMints } from "./claudeTokenMint";

/**
 * What Settings → Intelligence does with the folder of Claude setup tokens
 * (docs/claude-client.md, "A folder of setup tokens"): shows it, pins an
 * account, makes an open token file private again, and runs the guided add.
 * The pin is kept in the app's own folder as a name; a token never is.
 */

/** The record of the pinned account, in the app's data folder. */
export const TOKEN_PIN_FILE = "claude-token-pin.json";

export type ClaudeTokenFolders = {
  view(): Promise<ClaudeTokenFolderView>;
  change(change: ClaudeTokenChange): Promise<ClaudeTokenChanged>;
  mint(request: ClaudeTokenMintRequest): Promise<ClaudeTokenMintAnswer>;
};

/** The account the person pinned, or none; a damaged record reads as none. */
export function readTokenPin(dir: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, TOKEN_PIN_FILE), "utf8"));
    const account = (parsed as { account?: unknown } | null)?.account;
    return typeof account === "string" && account !== "" ? account : undefined;
  } catch {
    return undefined;
  }
}

function writeTokenPin(dir: string, account: string | undefined): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, TOKEN_PIN_FILE), `${JSON.stringify({ version: 1, account })}\n`);
}

export type TokenFoldersDeps = {
  /** The app's data folder, where the pin is kept. */
  dir: string;
  /** Stand-ins for tests; production reads the real environment and client. */
  mint?: Partial<MintDeps>;
  env?: NodeJS.ProcessEnv;
  uid?: number | undefined;
};

export function claudeTokenFoldersFor(deps: TokenFoldersDeps): ClaudeTokenFolders {
  configureClaudeTokenPin(readTokenPin(deps.dir));
  const folder = () => claudeTokenFolder() ?? defaultTokenFolder();
  const claude = deps.mint?.claude ?? (() => primeClaudeExecutable());
  const mints = new TokenMints({
    folder,
    claude,
    env: () => hostEnv(),
    onKept: forgetTokenFolderPick,
    ...deps.mint,
  });
  const view = async (): Promise<ClaudeTokenFolderView> =>
    describeTokenFolder({
      ...("uid" in deps ? { uid: deps.uid } : {}),
      ...(deps.env ? { env: deps.env } : {}),
      canAdd: (deps.mint?.platform ?? hostPlatform()) !== "win32" && (await claude()) !== undefined,
    });
  return {
    view,
    async change(change) {
      let refused = false;
      if (change.kind === "pin") {
        const known =
          change.account === null ||
          (await scanTokenFolder(folder())).tokens.some((t) => t.account === change.account);
        if (known) {
          const account = change.account ?? undefined;
          writeTokenPin(deps.dir, account);
          configureClaudeTokenPin(account);
        } else refused = true;
      } else {
        refused = !(await makeTokenFilePrivate(change.name));
      }
      return { view: await view(), refused };
    },
    async mint(request) {
      let mint: ClaudeTokenMint | undefined;
      if (request.kind === "start") mint = await mints.start(request.account, request.replace);
      else if (request.kind === "poll") mint = mints.poll(request.id);
      else if (request.kind === "code") mint = mints.code(request.id, request.code);
      else mint = mints.cancel(request.id);
      return { ...(mint ? { mint } : {}), view: await view() };
    },
  };
}
