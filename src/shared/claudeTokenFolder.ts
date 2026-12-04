import { z } from "zod";

/**
 * The folder of Claude setup tokens, as Settings → Intelligence shows it
 * (docs/claude-client.md, "A folder of setup tokens"): which tokens are
 * there, which one a launch uses, which files were passed over and why, and
 * when a launch would not use the folder at all. A view never carries a
 * token's value: only its digest, which tells two tokens apart.
 */

/** Why a file in the folder is not a token in use. */
export const TOKEN_PASS_REASONS = ["open", "not-own", "link", "not-file", "bad-name"] as const;
export const tokenPassReasonSchema = z.enum(TOKEN_PASS_REASONS);
export type TokenPassReason = z.infer<typeof tokenPassReasonSchema>;

/** Whether a token file holds a token the app can hand to the client. */
export const tokenHealthSchema = z.enum(["usable", "unusable"]);
export type TokenHealth = z.infer<typeof tokenHealthSchema>;

export const claudeTokenRowSchema = z.object({
  /** The name before `.token`. */
  account: z.string(),
  /** Equal tokens, equal digests; nothing of the value. Absent for a file that holds no token. */
  digest: z.string().optional(),
  health: tokenHealthSchema,
  /** The token the next launch runs on. */
  inUse: z.boolean(),
  pinned: z.boolean(),
});
export type ClaudeTokenRow = z.infer<typeof claudeTokenRowSchema>;

export const claudePassedFileSchema = z.object({
  name: z.string(),
  reason: tokenPassReasonSchema,
  /** The mode can be set to the person's own alone from here. */
  fixable: z.boolean(),
});
export type ClaudePassedFile = z.infer<typeof claudePassedFileSchema>;

/**
 * What the next launch signs in with:
 * `folder` a token from this folder; `run-settings` the token program or
 * pool a run's settings file names, which comes first; `sign-in` Claude
 * Code's own browser sign-in, because no token above could be used.
 */
export const CLAUDE_TOKEN_ROUTES = ["folder", "run-settings", "sign-in"] as const;
export const claudeTokenRouteSchema = z.enum(CLAUDE_TOKEN_ROUTES);
export type ClaudeTokenRoute = z.infer<typeof claudeTokenRouteSchema>;

export const claudeTokenFolderViewSchema = z.object({
  /** The full path of the folder the app reads. */
  folder: z.string(),
  /** Whether the person's run settings named it, or it is the default beside their other tool configuration. */
  folderSource: z.enum(["default", "run-settings"]),
  exists: z.boolean(),
  tokens: z.array(claudeTokenRowSchema),
  passedOver: z.array(claudePassedFileSchema),
  route: claudeTokenRouteSchema,
  /** The account the person pinned, even when its token is gone. */
  pinned: z.string().optional(),
  /** The pinned account has no usable token, so another one (or the sign-in) serves. */
  pinnedUnusable: z.boolean(),
  /** The environment the app started in sets `CLAUDE_CODE_OAUTH_TOKEN`; a launch never uses it. */
  terminalTokenSet: z.boolean(),
  /** Whether this computer can start a guided add (it needs the Claude client). */
  canAdd: z.boolean(),
});
export type ClaudeTokenFolderView = z.infer<typeof claudeTokenFolderViewSchema>;

/** A change to the folder's use: pin an account (null clears the pin), or make a token file private again. */
export const claudeTokenChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pin"), account: z.string().nullable() }),
  z.object({ kind: z.literal("fix"), name: z.string() }),
]);
export type ClaudeTokenChange = z.infer<typeof claudeTokenChangeSchema>;

export const claudeTokenChangedSchema = z.object({
  view: claudeTokenFolderViewSchema,
  /** The change was refused: the account or file is not there any more. */
  refused: z.boolean(),
});
export type ClaudeTokenChanged = z.infer<typeof claudeTokenChangedSchema>;

/** Why a guided add stopped, in a word a window can say. */
export const MINT_PROBLEMS = [
  "name",
  "exists",
  "busy",
  "no-client",
  "unsupported",
  "timeout",
  "client",
  "ended",
  "write",
  "cancelled",
  "other",
] as const;
export const mintProblemSchema = z.enum(MINT_PROBLEMS);
export type MintProblem = z.infer<typeof mintProblemSchema>;

/**
 * One guided add. It waits for the person to sign in on the page `url`
 * names, which they open themselves; the app handles no password and no
 * token value.
 */
export const claudeTokenMintSchema = z.object({
  id: z.string(),
  account: z.string(),
  state: z.enum(["starting", "waiting", "done", "failed"]),
  /** The sign-in address the client printed, once it has. */
  url: z.string().optional(),
  /** The new token's digest, once kept. */
  digest: z.string().optional(),
  problem: mintProblemSchema.optional(),
});
export type ClaudeTokenMint = z.infer<typeof claudeTokenMintSchema>;

export const claudeTokenMintRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), account: z.string(), replace: z.boolean() }),
  z.object({ kind: z.literal("poll"), id: z.string() }),
  /** The code the sign-in page shows when it shows one, handed on to the client. */
  z.object({ kind: z.literal("code"), id: z.string(), code: z.string() }),
  z.object({ kind: z.literal("cancel"), id: z.string() }),
]);
export type ClaudeTokenMintRequest = z.infer<typeof claudeTokenMintRequestSchema>;

/** The answer to a mint request; `mint` is absent when the job is not there (an old id). */
export const claudeTokenMintAnswerSchema = z.object({
  mint: claudeTokenMintSchema.optional(),
  view: claudeTokenFolderViewSchema,
});
export type ClaudeTokenMintAnswer = z.infer<typeof claudeTokenMintAnswerSchema>;
