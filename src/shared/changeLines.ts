import { z } from "zod";

/**
 * A change's files and one file's lines, as a merge card opens them
 * (docs/card-authoring.md, "Reading a change's lines"). Every view reads
 * these two answers, the phones included.
 */

/** The most lines one answer about a file holds. */
export const CHANGE_LINES_PAGE = 2_000;
/** The most of one line shown; what is left is counted. */
export const CHANGE_LINE_LENGTH = 2_000;
/** Where an answer ends early, so a page of long lines still crosses a connection and is colored quickly. */
export const CHANGE_PAGE_CHARACTERS = 200_000;

const count = z.number().int().nonnegative();

/** A version's commit, by its whole name. */
export const changeVersionNameSchema = z.string().regex(/^[0-9a-f]{7,64}$/);

/** One file of a change. Its place in the list names it, so no request ever carries a path. */
export const changedFileSchema = z.object({
  path: z.string(),
  /** The name it had, when the change renamed it. */
  from: z.string().optional(),
  change: z.enum(["added", "deleted", "renamed", "changed"]),
  kind: z.enum(["text", "picture", "binary", "link", "submodule"]),
  added: count,
  deleted: count,
  generated: z.boolean(),
  /** A file with no lines to show says its sizes in bytes. */
  sizeBefore: count.optional(),
  sizeAfter: count.optional(),
  /** Whether it may run as a program now, when the change moved that. */
  runs: z.boolean().optional(),
});
export type ChangedFile = z.infer<typeof changedFileSchema>;

/** Why a change cannot be opened now; each view words it. */
const closed = z.object({
  state: z.literal("unavailable"),
  /** The computer that alone holds this version, when it is out of reach. */
  computer: z.string().optional(),
});

export const changeFilesSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    /** The version these files are of, which each of its files is asked at. */
    version: z.string(),
    /** The card's newest version, when it has moved on from `version`. */
    newer: z.string().optional(),
    files: z.array(changedFileSchema),
  }),
  closed,
]);
export type ChangeFiles = z.infer<typeof changeFilesSchema>;

export const changeLineSchema = z.object({
  kind: z.enum(["same", "added", "deleted"]),
  /** One line, each hidden character a mark. */
  text: z.string(),
  /** How many characters of it are left out. */
  cut: count.optional(),
  /** The file's last line, with no line break after it. */
  last: z.literal(true).optional(),
});
export type ChangeLine = z.infer<typeof changeLineSchema>;

export const changeHunkSchema = z.object({
  /** The first line's number in the file before the change and after it. */
  before: count,
  after: count,
  lines: z.array(changeLineSchema),
});
export type ChangeHunk = z.infer<typeof changeHunkSchema>;

export const changeFileLinesSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("ready"),
    hunks: z.array(changeHunkSchema),
    /** Where the next answer goes on, or null once every line was given. */
    next: count.nullable(),
  }),
  /** More text than one reading can hold. */
  z.object({ state: z.literal("large") }),
  closed,
]);
export type ChangeFileLines = z.infer<typeof changeFileLinesSchema>;
