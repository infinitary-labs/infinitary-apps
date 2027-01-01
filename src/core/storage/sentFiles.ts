import {
  type SentFile,
  type SentPictureOwner,
  sentFileSchema,
  sentFilesOf,
  wordsWithFiles,
} from "@shared/attachments";
import { z } from "zod";
import type { AppDatabase } from "./db";
import { steerPictures } from "./sentPictureRead";
import { prepared } from "./statements";

/**
 * Files you sent (docs/composer.md, "Files you sent"): the text files a
 * captain's line carried, read back by name and size from the record that
 * kept them, for a view to draw as a row in place of the preview the first
 * mate read. Where each copy lives stays here.
 */

function parsed(json: string | null | undefined): unknown {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

type Entry = Parameters<typeof sentFilesOf>[0] & object;

/** Each entry of a list that reads as a file, with whatever else its record keeps of it. */
function entries(value: unknown): Entry[number][] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry: unknown): entry is Entry[number] => {
    return sentFileSchema.safeParse(entry).success;
  });
}

/** A message's list holds its pictures too (`captain_asks.images_json`). */
function askEntries(json: string | null): Entry[number][] {
  const value = parsed(json);
  if (!Array.isArray(value)) return [];
  return entries(
    value.filter((entry: unknown) => {
      const kind = (entry as { kind?: unknown } | null)?.kind;
      return kind === "text" || kind === "file" || kind === "reference";
    }),
  );
}

/**
 * A choice's files (`ChoiceCarriedRecord.sentFiles`); a row saved without its
 * copy points at it only through the kept files, the last of the list.
 */
function choiceEntries(record: unknown): Entry[number][] {
  const carried = record as { sentFiles?: unknown; keptFiles?: unknown } | undefined;
  const sent = entries(carried?.sentFiles);
  const kept = entries(carried?.keptFiles);
  return sent.map((file, index) =>
    file.path ? file : (kept[index - (sent.length - kept.length)] ?? file),
  );
}

/** A steer's files (`SteerEventData`): `fileCopies` beside `files`, which older builds lack. */
function steerEntries(data: Record<string, unknown> | null | undefined): Entry[number][] {
  const sent = entries(data?.files);
  const copies = entries(data?.fileCopies);
  return copies.length === sent.length ? copies : sent;
}

/** A message's text files (`captain_asks.images_json`, beside its pictures). */
export function askFiles(json: string | null, owner?: SentPictureOwner): SentFile[] {
  return sentFilesOf(askEntries(json), owner) ?? [];
}

export function lineFiles(json: string | null | undefined, owner?: SentPictureOwner): SentFile[] {
  return sentFilesOf(entries(parsed(json)), owner) ?? [];
}

export function choiceFiles(payloadJson: string, owner?: SentPictureOwner): SentFile[] {
  return carriedFiles(carriedIn(payloadJson), owner);
}

export function carriedFiles(record: unknown, owner?: SentPictureOwner): SentFile[] {
  return sentFilesOf(choiceEntries(record), owner) ?? [];
}

function carriedIn(payloadJson: string | null): unknown {
  return (parsed(payloadJson) as { carried?: unknown } | null | undefined)?.carried;
}

export function steerFiles(
  event: { data: Record<string, unknown> | null },
  owner?: SentPictureOwner,
): SentFile[] {
  return sentFilesOf(steerEntries(event.data), owner) ?? [];
}

// i18n-exempt: SQL, never shown to a person
const ASK = "SELECT images_json FROM captain_asks WHERE id = ?";
// i18n-exempt: SQL, never shown to a person
const LINE = "SELECT files_json FROM card_messages WHERE id = ? AND who = 'captain'";
// i18n-exempt: SQL, never shown to a person
const CHOICE = `SELECT payload_json FROM card_observations
  WHERE seq = ? AND kind = 'action' AND actor = 'captain'`;
// i18n-exempt: SQL, never shown to a person
const STEER =
  "SELECT data_json FROM task_events WHERE id = ? AND kind = 'steered' AND actor = 'captain'";

const copySchema = sentFileSchema.pick({ name: true, bytes: true }).extend({
  kind: z.enum(["text", "file", "reference"]),
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SentFileCopy = z.infer<typeof copySchema>;

/** What file `number` (from 1) of what `owner` sent points at, when its record kept that. */
export function sentFileCopy(
  db: AppDatabase,
  owner: SentPictureOwner,
  number: number,
): SentFileCopy | undefined {
  const column = (sql: string, name: string): string | null =>
    (prepared(db, sql).get(owner.id) as Record<string, string | null> | undefined)?.[name] ?? null;
  const list = () => {
    switch (owner.kind) {
      case "ask":
        return askEntries(column(ASK, "images_json"));
      case "card-message":
        return entries(parsed(column(LINE, "files_json")));
      case "choice":
        return choiceEntries(carriedIn(column(CHOICE, "payload_json")));
      case "steer":
        return steerEntries(
          parsed(column(STEER, "data_json")) as Record<string, unknown> | null | undefined,
        );
    }
  };
  const file = list()[number - 1];
  // Pasted text has no row that opens, so no read of it either.
  if (file?.pasted) return undefined;
  const copy = copySchema.safeParse(file);
  return copy.success ? copy.data : undefined;
}

type SteerShape = { actor?: string | null; text: string; data: Record<string, unknown> | null };

/** The words `SteerEventData.words` spans, empty when they typed none; undefined without a span that fits. */
export function spanWords(steer: SteerShape): string | undefined {
  const span = steer.data?.words as { from?: unknown; to?: unknown } | undefined;
  if (!span || typeof span.from !== "number" || typeof span.to !== "number") return undefined;
  if (span.from > span.to || span.to > steer.text.length) return undefined;
  return steer.text.slice(span.from, span.to).trim();
}

/**
 * The words a captain's steer that sent files typed: those it saved apart
 * (`SteerEventData.typed`), else the span its text carries; undefined for a
 * steer that sent no file, or one whose words cannot be found.
 */
export function steerTyped(steer: SteerShape): string | undefined {
  if (steer.actor !== "captain" || !steerFiles(steer).length) return undefined;
  const typed = steer.data?.typed;
  return typeof typed === "string" ? typed : spanWords(steer);
}

/**
 * A captain's steer as a text-only reader shows it (task history, task
 * detail, the event stream): their words and the files' names, never the
 * previews and pointers the crewmate was sent. The saved steer keeps them.
 */
export function steerReceipt(steer: SteerShape): string {
  const typed = steerTyped(steer);
  return typed === undefined
    ? steer.text
    : wordsWithFiles(typed, steerFiles(steer), steerPictures(steer));
}
