import { z } from "zod";

/**
 * Why a folder cannot be the source of a Claude account's personal
 * instructions, skills and plugins (docs/personal-resources.md, "A folder
 * for an account"); `not-claude` is an account of another provider, which
 * stays on Home.
 */
export const personalSourceRefusalSchema = z.enum([
  "not-absolute",
  "missing",
  "not-a-folder",
  "unreadable",
  "nothing-to-read",
  "login-folder",
  "not-claude",
]);

export type PersonalSourceRefusalWhy = z.infer<typeof personalSourceRefusalSchema>;

/** The answer to choosing a source: saved, or why the choice left the account as it was. */
export const personalSourceResultSchema = z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), why: personalSourceRefusalSchema }),
]);

export type PersonalSourceResult = z.infer<typeof personalSourceResultSchema>;
