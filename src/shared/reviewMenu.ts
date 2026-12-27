import { z } from "zod";

/**
 * The merge card's Request review menu (docs/forge.md, "Asking for a review
 * from the merge card"): who the crewmate suggests, as it names them with
 * show_merge_card, and what the window reads and sends from the menu.
 */

/** The most reviewers a crewmate suggests, best fit first. */
export const MAX_REVIEW_SUGGESTIONS = 5;

/** A reviewer's handle as the host names them: letters, digits and hyphens, with `/` for a team. */
export const reviewLoginSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .transform((login) => login.replace(/^@/, ""))
  .pipe(z.string().min(1).max(100));

/** One suggestion: who, and one line on why they fit this change. */
export const reviewerSuggestionSchema = z.strictObject({
  login: reviewLoginSchema,
  why: z.string().trim().min(1).max(160),
});
export type ReviewerSuggestion = z.infer<typeof reviewerSuggestionSchema>;

/** The suggestions as show_merge_card takes them. */
export const reviewerSuggestionsSchema = z
  .array(reviewerSuggestionSchema)
  .max(MAX_REVIEW_SUGGESTIONS);

/** What a task keeps of its merge card's menu, for its change `number`. */
export type KeptReviewMenu = {
  number: number;
  suggestions: ReviewerSuggestion[];
  /** The people one press asked, at the version it asked them. */
  requested?: { logins: string[]; head: string; at: number };
};

/** One row of the open menu. */
export const reviewMenuItemSchema = z.strictObject({
  login: z.string().min(1),
  /** The crewmate's line on why; absent for a name the host listed itself. */
  why: z.string().optional(),
  /** The host already lists them as asked: drawn ticked and dim. */
  asked: z.boolean(),
});
export type ReviewMenuItem = z.infer<typeof reviewMenuItemSchema>;

/** What the window reads when it opens the menu. */
export const reviewMenuViewSchema = z.strictObject({
  /** The pull request is still a draft: the last item marks it ready first. */
  draft: z.boolean(),
  /** `crew` the crewmate's ranked suggestions; `host` who the host would ask, when it named none. */
  from: z.enum(["crew", "host"]),
  items: z.array(reviewMenuItemSchema),
  /** The pull request's head the menu was read at; the press carries it back. */
  head: z.string().optional(),
  /** The card's offer the menu belongs to; the press carries it back. */
  offerId: z.string().optional(),
  /** In words, when the menu cannot be offered now. */
  refusal: z.string().optional(),
});
export type ReviewMenuView = z.infer<typeof reviewMenuViewSchema>;

/** The window's press: the card, and the people ticked or typed. */
export const requestReviewInputSchema = z.strictObject({
  cardId: z.string().min(1).max(128),
  logins: z.array(reviewLoginSchema).min(1),
  /** The head and offer the displayed menu was read at: a press for any other asks no one. */
  head: z.string().min(1),
  /** Whether the displayed last item also marks the pull request ready: a press never grows that effect. */
  draft: z.boolean(),
  offerId: z.string().optional(),
});
export type RequestReviewInput = z.infer<typeof requestReviewInputSchema>;

/** What the press did: who the host now lists as asked, or why nothing was sent. */
export const requestReviewResultSchema = z.strictObject({
  requested: z.array(z.string()),
  /** A draft the host now reads as ready, whether or not anyone was asked. */
  ready: z.boolean().optional(),
  /** The host could not be read back: reread the menu before sending again. */
  uncertain: z.boolean().optional(),
  refusal: z.string().optional(),
});
export type RequestReviewResult = z.infer<typeof requestReviewResultSchema>;

/** The host op on a merge card's action that draws the menu in place of a button. */
export const REQUEST_REVIEW_OP = "request-review" as const;

/** The host's own Request review action: its marker and its op together, never one an author declares. */
export const isReviewMenu = (action: {
  menu?: string | undefined;
  effect?: { kind: string; op?: string } | undefined;
}): boolean =>
  action.menu === "review" &&
  action.effect?.kind === "host" &&
  action.effect.op === REQUEST_REVIEW_OP;
