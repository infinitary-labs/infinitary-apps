import { z } from "zod";

/**
 * The Claude accounts a person chooses between in Settings → Intelligence
 * (docs/claude-accounts.md): one distinct row for each setup token the app
 * knows, and one for the sign-in this computer's Claude Code already holds.
 * A view never carries a token's value; a save carries it once, in, and the
 * core keeps it in the app's protected secrets.
 */

/** Where an account's token comes from, as the row names it. */
export const CLAUDE_ACCOUNT_SOURCES = ["setup-token", "file", "program", "sign-in"] as const;
export const claudeAccountSourceSchema = z.enum(CLAUDE_ACCOUNT_SOURCES);
export type ClaudeAccountSourceKind = z.infer<typeof claudeAccountSourceSchema>;

/**
 * Who owns the account: the person in Settings (`app`, which Settings may
 * replace, pin or remove), a run's settings file (`run-settings`, shown and
 * never edited here), or the Claude Code sign-in on this computer (`sign-in`).
 */
export const claudeAccountOriginSchema = z.enum(["app", "run-settings", "sign-in"]);
export type ClaudeAccountOrigin = z.infer<typeof claudeAccountOriginSchema>;

/** The id of the row for the sign-in this computer's Claude Code holds. */
export const CLAUDE_SIGN_IN_ACCOUNT = "sign-in";

/** One account never merges into another: each has its own row, id and status. */
export const claudeAccountRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The plan the person said it is on; the token itself says nothing, so it is never guessed. */
  plan: z.string().optional(),
  source: claudeAccountSourceSchema,
  origin: claudeAccountOriginSchema,
  /** Epoch ms the token stops working, when the person said so. */
  expiresAt: z.number().optional(),
  /** The account every turn runs on (pinned mode), or is chosen from (spread mode). */
  pinned: z.boolean(),
  /** The account the next turn runs on now. */
  inUse: z.boolean(),
  /** Claude refused this very token; the mark ends the moment the token is replaced. */
  refused: z
    .object({
      /** The typed refusal as Claude sent it, for its support: `oauth_org_not_allowed, HTTP 403`. */
      code: z.string().optional(),
      /** Epoch ms the refusal was seen. */
      at: z.number(),
    })
    .optional(),
  /** Whether the app measures this account's allowance; a token's plan is not read. */
  measured: z.boolean(),
  /** The token cannot be read now: its file is gone, its program fails, or Secrets is locked. */
  unreadable: z.boolean().optional(),
});
export type ClaudeAccountRow = z.infer<typeof claudeAccountRowSchema>;

export const CLAUDE_ACCOUNT_MODES = ["pinned", "spread"] as const;
export const claudeAccountModeSchema = z.enum(CLAUDE_ACCOUNT_MODES);
export type ClaudeAccountMode = z.infer<typeof claudeAccountModeSchema>;

export const claudeAccountsViewSchema = z.object({
  mode: claudeAccountModeSchema,
  rows: z.array(claudeAccountRowSchema),
  /** Whether this computer keeps Secrets, which a pasted token needs. */
  canPaste: z.boolean(),
  /** A run's settings file names the tokens, so Settings lists them and changes none. */
  runSettings: z.boolean(),
});
export type ClaudeAccountsView = z.infer<typeof claudeAccountsViewSchema>;

/** A longest name, plan or program part the form takes. */
export const CLAUDE_ACCOUNT_NAME_LENGTH = 80;
export const CLAUDE_ACCOUNT_TOKEN_LENGTH = 2048;

/** Where a new token is read from; a pasted one is the only value that travels in a request. */
export const claudeAccountTokenFromSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("paste"), token: z.string().max(CLAUDE_ACCOUNT_TOKEN_LENGTH) }),
  z.object({ kind: z.literal("file"), path: z.string().max(4096) }),
  z.object({
    kind: z.literal("program"),
    command: z.array(z.string().max(4096)).min(1).max(32),
  }),
]);
export type ClaudeAccountTokenFrom = z.infer<typeof claudeAccountTokenFromSchema>;

export const claudeAccountSaveSchema = z.object({
  /** An existing account's id to replace its token; absent adds one. */
  id: z.string().optional(),
  name: z.string().max(CLAUDE_ACCOUNT_NAME_LENGTH),
  plan: z.string().max(CLAUDE_ACCOUNT_NAME_LENGTH).optional(),
  /** Epoch ms; the longest a setup token lives is a year, which the form suggests. */
  expiresAt: z.number().optional(),
  from: claudeAccountTokenFromSchema,
});
export type ClaudeAccountSave = z.infer<typeof claudeAccountSaveSchema>;

/**
 * Why a save was refused, a closed set the form words: no name or one an
 * account already has, a token that is not one, a file or program that gives
 * none, Secrets that cannot keep a pasted one, or Claude that did not answer
 * the test (`claude-refused` carries what it said).
 */
export const CLAUDE_ACCOUNT_PROBLEMS = [
  "name",
  "name-taken",
  "token",
  "file",
  "program",
  "no-secrets",
  "secrets-locked",
  "run-settings",
  "claude-refused",
  "claude-unreachable",
] as const;
export const claudeAccountProblemSchema = z.enum(CLAUDE_ACCOUNT_PROBLEMS);
export type ClaudeAccountProblem = z.infer<typeof claudeAccountProblemSchema>;

export const claudeAccountSavedSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), view: claudeAccountsViewSchema, id: z.string() }),
  z.object({
    ok: z.literal(false),
    problem: claudeAccountProblemSchema,
    /** What Claude said, as its support quotes it, with `claude-refused`. */
    said: z.string().optional(),
    view: claudeAccountsViewSchema,
  }),
]);
export type ClaudeAccountSaved = z.infer<typeof claudeAccountSavedSchema>;

/** One change to the list that needs no token. */
export const claudeAccountChangeSchema = z.discriminatedUnion("kind", [
  /** Pin an account: the only one a turn runs on (pinned mode). */
  z.object({ kind: z.literal("pin"), id: z.string() }),
  z.object({ kind: z.literal("remove"), id: z.string() }),
  z.object({ kind: z.literal("mode"), mode: claudeAccountModeSchema }),
  /** The captain's word that a refused account may be tried again. */
  z.object({ kind: z.literal("try-again"), id: z.string() }),
  /** Ask Claude once on this account's token, spending a turn's worth of nothing. */
  z.object({ kind: z.literal("test"), id: z.string() }),
]);
export type ClaudeAccountChange = z.infer<typeof claudeAccountChangeSchema>;

export const claudeAccountChangedSchema = z.object({
  view: claudeAccountsViewSchema,
  /** For `test`: whether Claude answered, or what it said. */
  tested: z
    .discriminatedUnion("ok", [
      z.object({ ok: z.literal(true) }),
      z.object({
        ok: z.literal(false),
        problem: claudeAccountProblemSchema,
        said: z.string().optional(),
      }),
    ])
    .optional(),
});
export type ClaudeAccountChanged = z.infer<typeof claudeAccountChangedSchema>;
