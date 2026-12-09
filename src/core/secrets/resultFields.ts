import { open } from "node:fs/promises";
import { readJson } from "./bringJson";
import { zeroFill } from "./bringReaders";

/**
 * The typed fields a secret use may hand back (docs/secrets.md, "Typed
 * result"). The person approves the field set on the use's card, and the
 * only text that can leave a program is a number inside its stated range and
 * places, or a calendar date.
 */
export type ResultField =
  | { name: string; kind: "number"; minimum: number; maximum: number; multipleOf: number }
  | { name: string; kind: "date" };

/** What a run hands back: each approved field by name. */
export type ResultValues = Record<string, number | string>;

/** Why a run's output did not fit its approved fields; never a value. `output` names no field. */
export type ResultProblem = {
  field?: string;
  problem: "missing" | "kind" | "range" | "places" | "format" | "output";
};

/** What a use that named fields carries beside its exit status: the fields, or why they did not fit. */
export type ResultFacts = { result?: ResultValues; resultProblem?: ResultProblem };

export type ResultAnswer = { result: ResultValues } | { resultProblem: ResultProblem };

/** The most standard output a run may print for its fields to be read. */
export const RESULT_OUTPUT_MAX_BYTES = 64 * 1024;
export const RESULT_FIELDS_MAX = 4;
/** Keeps every accepted number exact as a double: at most 9 whole and 6 decimal digits. */
const BOUND_MAX = 1e9;
const PLACES_MAX = 6;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const BARRED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

type Decimal = { negative: boolean; digits: bigint; scale: number };

/** A JSON number's text as an exact decimal, never through a double. */
function decimal(text: string): Decimal | undefined {
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/.exec(text);
  if (!match) return undefined;
  const exponent = Number(match[4] ?? 0);
  if (Math.abs(exponent) > 400) return undefined;
  const fraction = match[3] ?? "";
  let digits = BigInt(`${match[2]}${fraction}`);
  let scale = fraction.length - exponent;
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale--;
  }
  return { negative: match[1] === "-" && digits !== 0n, digits, scale };
}

function compare(a: Decimal, b: Decimal): number {
  const scale = Math.max(a.scale, b.scale);
  const align = (one: Decimal) =>
    (one.negative ? -1n : 1n) * one.digits * 10n ** BigInt(scale - one.scale);
  const [x, y] = [align(a), align(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** How many decimal places a multipleOf of 1, 0.1, ... 0.000001 stands for. */
function placesOf(multipleOf: number): number | undefined {
  for (let places = 0; places <= PLACES_MAX; places++)
    if (multipleOf === Number(`1e-${places}`)) return places;
  return undefined;
}

function boundOk(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > BOUND_MAX)
    return false;
  const exact = decimal(String(value));
  return exact !== undefined && exact.scale <= PLACES_MAX;
}

/**
 * The fields a result_schema names, in name order, or undefined when the
 * schema asks for anything Secrets does not take: an object root of one to
 * four required properties, each a number with a minimum, a maximum and a
 * multipleOf of 1 down to 0.000001, or a string with format date. Nothing
 * else rides along, so no text a program prints can leave through it.
 */
export function resultFieldsOf(schema: unknown): ResultField[] | undefined {
  if (!plainObject(schema) || !exactKeys(schema, ["type", "required", "properties"]))
    return undefined;
  if (schema.type !== "object") return undefined;
  const { required, properties } = schema;
  if (!plainObject(properties) || !Array.isArray(required)) return undefined;
  const names = Object.keys(properties);
  if (names.length < 1 || names.length > RESULT_FIELDS_MAX) return undefined;
  if (
    required.length !== names.length ||
    !required.every((name) => typeof name === "string" && names.includes(name)) ||
    new Set(required).size !== required.length
  )
    return undefined;
  const fields: ResultField[] = [];
  for (const name of [...names].sort()) {
    if (!FIELD_NAME.test(name) || BARRED_NAMES.has(name)) return undefined;
    const one = properties[name];
    if (!plainObject(one)) return undefined;
    if (one.type === "string") {
      if (!exactKeys(one, ["type", "format"]) || one.format !== "date") return undefined;
      fields.push({ name, kind: "date" });
      continue;
    }
    if (one.type !== "number" || !exactKeys(one, ["type", "minimum", "maximum", "multipleOf"]))
      return undefined;
    const { minimum, maximum, multipleOf } = one;
    if (!boundOk(minimum) || !boundOk(maximum) || minimum > maximum) return undefined;
    if (typeof multipleOf !== "number" || placesOf(multipleOf) === undefined) return undefined;
    fields.push({ name, kind: "number", minimum, maximum, multipleOf });
  }
  return fields;
}

function calendarDate(text: string): boolean {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCFullYear(year);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The approved fields of a run's standard output: one JSON object whose
 * named top-level fields are read exactly (`readJson`), every other field
 * skipped unread. A number is judged from its text, never through a double.
 */
export function readResult(output: Buffer, fields: readonly ResultField[]): ResultAnswer {
  if (output.length > RESULT_OUTPUT_MAX_BYTES) return { resultProblem: { problem: "output" } };
  const numbers = fields.filter((field) => field.kind === "number").map((field) => field.name);
  const found = readJson(
    output,
    fields.map((field) => field.name),
    numbers,
  );
  if (!found) return { resultProblem: { problem: "output" } };
  try {
    const values: ResultValues = {};
    for (const field of fields) {
      const read = found.get(field.name);
      const problem = (kind: NonNullable<ResultProblem["problem"]>) => ({
        resultProblem: { field: field.name, problem: kind },
      });
      if (read === undefined) return problem("missing");
      if (read === "not-text") return problem("kind");
      if (!Buffer.isBuffer(read)) return problem(field.kind === "date" ? "format" : "kind");
      const text = read.toString("utf8");
      if (field.kind === "date") {
        if (!calendarDate(text)) return problem("format");
        values[field.name] = text;
        continue;
      }
      const exact = decimal(text);
      const low = decimal(String(field.minimum));
      const high = decimal(String(field.maximum));
      if (!exact || !low || !high) return problem("range");
      if (compare(exact, low) < 0 || compare(exact, high) > 0) return problem("range");
      if (exact.scale > (placesOf(field.multipleOf) ?? 0)) return problem("places");
      // At most nine whole and six decimal digits, so the double holds them exactly.
      values[field.name] = Number(text) + 0;
    }
    return { result: values };
  } finally {
    zeroFill(found.values());
  }
}

/** A run's private standard output file, read once, never past the limit. */
export async function readResultFile(
  path: string,
  fields: readonly ResultField[],
): Promise<ResultAnswer> {
  let output: Buffer | undefined;
  try {
    const file = await open(path, "r");
    try {
      const buffer = Buffer.alloc(RESULT_OUTPUT_MAX_BYTES + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      output = buffer.subarray(0, bytesRead);
      return readResult(output, fields);
    } finally {
      await file.close();
      output?.fill(0);
    }
  } catch {
    return { resultProblem: { problem: "output" } };
  }
}
