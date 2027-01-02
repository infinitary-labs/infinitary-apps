import { z } from "zod";

/**
 * The panels backup as a window reads it
 * (docs/personal-panels.md, "Backing up your panels").
 */
export const backupViewSchema = z.strictObject({
  /** The repository the panels go to; null until the captain attaches one. */
  repository: z.strictObject({ name: z.string(), private: z.boolean().nullable() }).nullable(),
  /** When the last push finished, and the install branch it went to. */
  lastBackup: z.strictObject({ at: z.number(), branch: z.string() }).nullable(),
  /** The last failure's reason, kept while the backup tries again and after it stops; null after a push succeeds. */
  failure: z.string().nullable(),
  /** A push is going now. */
  working: z.boolean(),
  /** The app is signed in to GitHub, which creating a repository needs. */
  signedIn: z.boolean(),
});
export type BackupView = z.infer<typeof backupViewSchema>;

export const backupAttachSchema = z.discriminatedUnion("how", [
  /** A GitHub repository as owner/name or its address, or an address git can push to. */
  z.strictObject({
    how: z.literal("repository"),
    value: z.string().trim().min(1).max(500),
    /** The captain confirmed a public repository, or one whose privacy cannot be told, which each ask first. */
    allowPublic: z.boolean().optional(),
  }),
  /** A new private repository under the app's GitHub sign-in. */
  z.strictObject({ how: z.literal("create") }),
]);
export type BackupAttach = z.infer<typeof backupAttachSchema>;

export const backupAnswerSchema = z.strictObject({
  ok: z.boolean(),
  // A restore's question words what each of up to 100 picked panels asks for, 2,000 characters a panel at most.
  text: z.string().max(200_000),
  /** The answer is a question: confirm (the repository is public, or its privacy cannot be told; the panels ask for access) and ask again. */
  asks: z.enum(["public", "grants"]).optional(),
  /** With a `grants` question, a token for the commit and panels it describes; the restore's `confirmed` sends it back. */
  token: z.string().max(80).optional(),
});
export type BackupAnswer = z.infer<typeof backupAnswerSchema>;

export const backupInstallSchema = z.strictObject({
  branch: z.string().max(300),
  commit: z.string().max(80),
  /** The computer's name as its branch spells it. */
  computer: z.string().max(100),
  /** A development build's install, which Restore says apart from the released app's. */
  development: z.boolean(),
  at: z.number(),
  panels: z.array(z.string().max(200)).max(2_000),
});

export const backupInstallsSchema = z.strictObject({
  ok: z.boolean(),
  text: z.string().max(600),
  installs: z.array(backupInstallSchema).max(500),
});
export type BackupInstalls = z.infer<typeof backupInstallsSchema>;

export const backupRestoreSchema = z.strictObject({
  /** Absent restores from the attached repository. */
  repository: z.string().trim().min(1).max(500).optional(),
  branch: z.string().min(1).max(300),
  // A restore's question words every picked panel, so the pick is bounded by what the answer's text can hold.
  panels: z.array(z.string().min(1).max(200)).min(1).max(100),
  /** The `token` the `grants` question gave, sent back as the captain's yes; a branch that moved or another pick asks again. */
  confirmed: z.string().min(1).max(80).optional(),
});
export type BackupRestore = z.infer<typeof backupRestoreSchema>;

export const backupRepositoriesSchema = z.strictObject({
  ok: z.boolean(),
  text: z.string().max(600),
  /** The repositories the app's GitHub sign-in can push to, as owner/name. */
  repositories: z
    .array(z.strictObject({ fullName: z.string().max(200), private: z.boolean() }))
    .max(200),
});
export type BackupRepositories = z.infer<typeof backupRepositoriesSchema>;

export const backupInstallsAskSchema = z.strictObject({
  repository: z.string().trim().min(1).max(500).optional(),
});
