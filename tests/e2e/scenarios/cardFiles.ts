import { shellJobsRunning } from "../browserScript";
import { writeFilesCalls } from "../crewCards";
import type { Scenario } from "../mockProvider";
import { calledTool } from "../providerRequest";

/**
 * Marker prompt: the mock crewmate writes a letter into its working copy
 * with bash, then puts it on its card's files, as a crewmate hands the
 * captain a document to send (INF-3757, direction C). The card carries only
 * the reference; the journey's Save is what moves the bytes.
 */
export const CARD_FILES_PROMPT_MARKER = "hand me the letter on the card";
export const CARD_FILES_TITLE = "The letter to the landlord is ready";
/** The letter as the crewmate wrote it: its name in the working copy and in Downloads, and its bytes. */
export const CARD_FILE_LETTER = {
  path: "shots/landlord-letter.txt",
  name: "landlord-letter.txt",
  bytes: Buffer.from(
    [
      "Dear Ms. Alvarez,",
      "",
      "The heating in flat 4 has been off since Monday morning.",
      "Could someone look at the boiler this week? I am home after 5 PM every day.",
      "",
      "Kind regards,",
      "Sam Okafor",
      "",
    ].join("\n"),
  ),
} as const;

/**
 * Marker prompt: the crewmate hands the captain the whole repair pack - the
 * letter and four papers to send with it - which is more files than a card
 * shows whole, so they fold behind a counting row with Save all (INF-4427).
 */
export const CARD_FILES_PACK_PROMPT_MARKER = "hand me the whole repair pack on the card";
export const CARD_FILES_PACK_TITLE = "The repair pack for the landlord is ready";
/** The pack in the crewmate's order: the letter first, then what goes with it. */
export const CARD_FILES_PACK = [
  CARD_FILE_LETTER,
  {
    path: "shots/repair-request-form.txt",
    name: "repair-request-form.txt",
    bytes: Buffer.from(
      "Repair request\nFlat: 4\nWhat: boiler, no heating or hot water\nSince: Monday\n",
    ),
  },
  {
    path: "shots/boiler-pressure-gauge.txt",
    name: "boiler-pressure-gauge.txt",
    bytes: Buffer.from(
      "Photo note: the boiler's pressure gauge reads 0 bar, below the green band.\n",
    ),
  },
  {
    path: "shots/tenancy-repairs-clause.txt",
    name: "tenancy-repairs-clause.txt",
    bytes: Buffer.from("Clause 7: the landlord keeps the heating and hot water in repair.\n"),
  },
  {
    path: "shots/heating-log.csv",
    name: "heating-log.csv",
    bytes: Buffer.from("day,heating\nMonday,off\nTuesday,off\nWednesday,off\n"),
  },
] as const;

/**
 * The letter crewmate: write the file, then show the card naming it in
 * `files`; after the card it passes on to the default close-out. It reads
 * the whole conversation, because a write can resume it from a wake.
 */
export const cardFiles: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(CARD_FILES_PROMPT_MARKER)) return undefined;
    if (!calledTool(body, "bash"))
      return {
        calls: writeFilesCalls([{ path: CARD_FILE_LETTER.path, bytes: CARD_FILE_LETTER.bytes }]),
      };
    if (shellJobsRunning(body)) return { text: "The letter is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: CARD_FILES_TITLE,
              body: "<p>The letter asks for the boiler to be looked at this week. Save it, then send it from your own mail.</p>",
              files: [CARD_FILE_LETTER.path],
            },
          },
        ],
      };
    return undefined;
  };

export const cardFilesPack: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(CARD_FILES_PACK_PROMPT_MARKER))
      return undefined;
    if (!calledTool(body, "bash"))
      return {
        calls: writeFilesCalls(CARD_FILES_PACK.map(({ path, bytes }) => ({ path, bytes }))),
      };
    if (shellJobsRunning(body)) return { text: "The pack is still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: {
              title: CARD_FILES_PACK_TITLE,
              body: "<p>The letter asks for the boiler to be looked at this week; the four papers back it up. Save them, then send them from your own mail.</p>",
              files: CARD_FILES_PACK.map((file) => file.path),
            },
          },
        ],
      };
    return undefined;
  };

/**
 * A card whose words run past its body's height, so its files fold into the
 * named row, where each file's name is its own Save (#3361). The note is long
 * on purpose: short words draw the counting row instead.
 */
const LONG_CARD_NOTE = Array.from(
  { length: 30 },
  (_, at) =>
    `<p>Note ${at + 1}: the boiler has been off since Monday, and the flat is cold again each morning before work.</p>`,
).join("");

/** Marker prompt: the repair pack again, under the long note (#3361, named row). */
export const CARD_FILES_LONG_PROMPT_MARKER = "hand me the repair pack under a long note";
export const CARD_FILES_LONG_TITLE = "The repair pack for the landlord needs a long note";

/** Marker prompt: sixteen papers under the long note, so the named row clips names (#3361). */
export const CARD_FILES_SIXTEEN_PROMPT_MARKER = "hand me sixteen papers under a long note";
export const CARD_FILES_SIXTEEN_TITLE = "Sixteen papers for the landlord need a long note";
export const CARD_FILES_SIXTEEN = Array.from({ length: 16 }, (_, at) => {
  const name = `paper-${String(at + 1).padStart(2, "0")}-with-a-long-name-for-the-landlord.txt`;
  return { path: `shots/${name}`, name, bytes: Buffer.from(`Paper ${at + 1}\n`) };
});

/** A crewmate writes these files, then shows a card with the long note naming them. */
const foldedUnderLongNote =
  (
    marker: string,
    title: string,
    files: ReadonlyArray<{ path: string; bytes: Buffer }>,
  ): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(marker)) return undefined;
    if (!calledTool(body, "bash")) return { calls: writeFilesCalls(files) };
    if (shellJobsRunning(body)) return { text: "The papers are still being written." };
    if (!calledTool(body, "emit_card"))
      return {
        calls: [
          {
            name: "emit_card",
            args: { title, body: LONG_CARD_NOTE, files: files.map((file) => file.path) },
          },
        ],
      };
    return undefined;
  };

export const cardFilesLong: Scenario = foldedUnderLongNote(
  CARD_FILES_LONG_PROMPT_MARKER,
  CARD_FILES_LONG_TITLE,
  CARD_FILES_PACK,
);

export const cardFilesSixteen: Scenario = foldedUnderLongNote(
  CARD_FILES_SIXTEEN_PROMPT_MARKER,
  CARD_FILES_SIXTEEN_TITLE,
  CARD_FILES_SIXTEEN,
);
