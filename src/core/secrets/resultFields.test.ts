import { describe, expect, it } from "vitest";
import { operationKeys, type RecipientFacts } from "./recipient";
import { readResult, resultFieldsOf } from "./resultFields";

// Intent: INA-6's approved plan, part 1 (the captain's "Approve and build"):
// a secret use names up to four number or date fields with --result, and
// after exit status 0 the crew hears only those fields, or a typed field
// problem, never other output; a run that names no field keeps the operation
// key every saved decision already matches.

/** SCR-144's cost field set, as the plan spells it out. */
const COST_SCHEMA = {
  type: "object",
  required: ["cost_usd", "period_start"],
  properties: {
    cost_usd: { type: "number", minimum: 0, maximum: 1_000_000, multipleOf: 0.01 },
    period_start: { type: "string", format: "date" },
  },
};

const FIELDS = resultFieldsOf(COST_SCHEMA);
if (!FIELDS) throw new Error("The plan's own example must be a field set.");

const read = (text: string) => readResult(Buffer.from(text), FIELDS);

describe("the field set a run may name", () => {
  it("takes the plan's cost example, in name order", () => {
    expect(FIELDS).toEqual([
      { name: "cost_usd", kind: "number", minimum: 0, maximum: 1_000_000, multipleOf: 0.01 },
      { name: "period_start", kind: "date" },
    ]);
  });

  it.each([
    ["no fields", { type: "object", required: [], properties: {} }],
    [
      "five fields",
      {
        type: "object",
        required: ["a", "b", "c", "d", "e"],
        properties: Object.fromEntries(
          ["a", "b", "c", "d", "e"].map((name) => [name, { type: "string", format: "date" }]),
        ),
      },
    ],
    ["an optional field", { ...COST_SCHEMA, required: ["cost_usd"] }],
    [
      "free text",
      {
        type: "object",
        required: ["note"],
        properties: { note: { type: "string" } },
      },
    ],
    [
      "a text field with a pattern",
      {
        type: "object",
        required: ["note"],
        properties: { note: { type: "string", format: "date", pattern: ".*" } },
      },
    ],
    [
      "a multipleOf finer than 0.000001",
      {
        type: "object",
        required: ["x"],
        properties: { x: { type: "number", minimum: 0, maximum: 1, multipleOf: 0.0000001 } },
      },
    ],
    [
      "a multipleOf that is not a power of ten",
      {
        type: "object",
        required: ["x"],
        properties: { x: { type: "number", minimum: 0, maximum: 1, multipleOf: 0.25 } },
      },
    ],
    [
      "no maximum",
      {
        type: "object",
        required: ["x"],
        properties: { x: { type: "number", minimum: 0, multipleOf: 1 } },
      },
    ],
    [
      "a bound past a billion",
      {
        type: "object",
        required: ["x"],
        properties: { x: { type: "number", minimum: 0, maximum: 1e12, multipleOf: 1 } },
      },
    ],
    [
      "a minimum above the maximum",
      {
        type: "object",
        required: ["x"],
        properties: { x: { type: "number", minimum: 5, maximum: 1, multipleOf: 1 } },
      },
    ],
    ["an extra root key", { ...COST_SCHEMA, additionalProperties: true }],
    [
      "a name a shell could mistake",
      {
        type: "object",
        required: ["a b"],
        properties: { "a b": { type: "string", format: "date" } },
      },
    ],
  ])("refuses %s", (_name, schema) => {
    expect(resultFieldsOf(schema)).toBeUndefined();
  });

  it("refuses anything that is not an object schema", () => {
    for (const schema of [null, "text", 3, [], { type: "array" }])
      expect(resultFieldsOf(schema)).toBeUndefined();
  });
});

describe("the fields a run hands back", () => {
  it("reads the two named fields and skips the rest unread", () => {
    expect(
      read(
        '{"cost_usd": 424.80, "period_start": "2026-12-01", "debug": {"key": "sk-ant-invented"}, "note": "hello"}',
      ),
    ).toEqual({ result: { cost_usd: 424.8, period_start: "2026-12-01" } });
  });

  it("reads a number from its text, so 12 places of digits are never rounded away", () => {
    const wide = resultFieldsOf({
      type: "object",
      required: ["x"],
      properties: { x: { type: "number", minimum: 0, maximum: 999_999_999, multipleOf: 0.000001 } },
    });
    if (!wide) throw new Error("fixture");
    expect(readResult(Buffer.from('{"x": 123456789.123456}'), wide)).toEqual({
      result: { x: 123456789.123456 },
    });
    expect(readResult(Buffer.from('{"x": 1234567.1234567}'), wide)).toEqual({
      resultProblem: { field: "x", problem: "places" },
    });
  });

  it.each([
    [
      "a missing field",
      '{"period_start": "2026-12-01"}',
      { field: "cost_usd", problem: "missing" },
    ],
    [
      "a number written as text",
      '{"cost_usd": "424.80", "period_start": "2026-12-01"}',
      { field: "cost_usd", problem: "kind" },
    ],
    [
      "a date written as a number",
      '{"cost_usd": 4.2, "period_start": 20261201}',
      { field: "period_start", problem: "kind" },
    ],
    [
      "a number above its maximum",
      '{"cost_usd": 1000000.01, "period_start": "2026-12-01"}',
      { field: "cost_usd", problem: "range" },
    ],
    [
      "a negative number below its minimum",
      '{"cost_usd": -0.01, "period_start": "2026-12-01"}',
      { field: "cost_usd", problem: "range" },
    ],
    [
      "a number with a place too many",
      '{"cost_usd": 424.805, "period_start": "2026-12-01"}',
      { field: "cost_usd", problem: "places" },
    ],
    [
      "a date that is not on the calendar",
      '{"cost_usd": 4.2, "period_start": "2026-02-30"}',
      { field: "period_start", problem: "format" },
    ],
    [
      "a date with a time",
      '{"cost_usd": 4.2, "period_start": "2026-12-01T00:00:00Z"}',
      { field: "period_start", problem: "format" },
    ],
    ["output that is not JSON", "total: 424.80\n", { problem: "output" }],
    [
      "a duplicated field",
      '{"cost_usd": 1, "cost_usd": 2, "period_start": "2026-12-01"}',
      { problem: "output" },
    ],
    ["a top-level array", "[1, 2]", { problem: "output" }],
  ])("answers %s as a problem naming the field, never a value", (_name, text, problem) => {
    expect(read(text)).toEqual({ resultProblem: problem });
  });

  it("accepts a leap day and a number written with an exponent", () => {
    expect(read('{"cost_usd": 4.2e1, "period_start": "2028-02-29"}')).toEqual({
      result: { cost_usd: 42, period_start: "2028-02-29" },
    });
  });

  it("answers output past 64 KiB as an output problem", () => {
    const filler = "x".repeat(64 * 1024);
    expect(read(`{"cost_usd": 4.2, "period_start": "2026-12-01", "pad": "${filler}"}`)).toEqual({
      resultProblem: { problem: "output" },
    });
  });
});

describe("the operation key", () => {
  const facts: RecipientFacts = {
    executable: { path: "/usr/bin/python3", sha256: "a".repeat(64), copied: false },
    argv: ["/usr/bin/python3", "spend.py"],
    inputs: [{ index: 1, path: "/work/spend.py", sha256: "b".repeat(64) }],
    cwd: "/work",
    env: { ANTHROPIC_ADMIN_API_KEY: "anthropic-admin-api-key" },
    delivery: "environment",
  };

  it("is exactly the key a run with no fields has always had", () => {
    // Typed from the key main computed for these facts before fields existed.
    expect(operationKeys(facts).operation).toBe(
      "d27a8c2bab5783a150595a0db97d88fac764fd8d3bcaf5323f76e0fdb78a771b",
    );
  });

  it("changes with the field set, and with each limit in it", () => {
    const keyed = (result: RecipientFacts["result"]) =>
      operationKeys({ ...facts, ...(result ? { result } : {}) }).operation;
    const plain = keyed(undefined);
    const cost = keyed(FIELDS);
    expect(cost).not.toBe(plain);
    const wider = resultFieldsOf({
      ...COST_SCHEMA,
      properties: {
        ...COST_SCHEMA.properties,
        cost_usd: { ...COST_SCHEMA.properties.cost_usd, maximum: 2_000_000 },
      },
    });
    expect(keyed(wider)).not.toBe(cost);
  });
});
