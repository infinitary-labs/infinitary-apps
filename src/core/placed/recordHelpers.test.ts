import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SESSION_COPY_FROM_MAX } from "@shared/work";
import { describe, expect, it } from "vitest";
import { trip } from "../../../tests/helpers/recordTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { CONTRACT_CHANGES, changesWithout } from "../connection/contractChanges";
import { RECORD_COPY_HELPERS } from "./recordHelpers";

/**
 * Outside issue #2867: the helpers a Claude session started come home with
 * its record, however many there are, in orders of their own. The work
 * computer's real answers (`PlacedTasks`) and the home's real copy
 * (`RecordCopy`, `RecordHelpers`) meet over the wire's own shapes.
 */

const SESSION = "5b0c7a52-3d4e-4f60-8a71-92b3c4d5e6f7";
const NOW = CONTRACT_CHANGES.names;
const BEFORE = changesWithout(RECORD_COPY_HELPERS) ?? [];

const helperId = (n: number) => `a${n.toString(16).padStart(16, "0")}`;
const line = (n: number, text: string) =>
  `${JSON.stringify({
    parentUuid: null,
    isSidechain: true,
    agentId: helperId(n),
    sessionId: SESSION,
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text }] },
  })}\n`;
const facts = (n: number, description: string) =>
  JSON.stringify({ agentType: "general-purpose", description, toolUseId: `toolu_${n}` });

/** The session's helpers' folder in a record. */
const helpersIn = (record: string) => join(record, SESSION, "subagents");
const conversation = (n: number) => `agent-${helperId(n)}.jsonl`;
const factsFile = (n: number) => `agent-${helperId(n)}.meta.json`;

function seed(record: string, helpers: number): void {
  mkdirSync(helpersIn(record), { recursive: true });
  writeFileSync(join(record, `${SESSION}.jsonl`), line(0, "The main conversation."));
  for (let n = 0; n < helpers; n++) {
    writeFileSync(join(helpersIn(record), conversation(n)), line(n, `Hatch ${n} has 40 rivets.`));
    writeFileSync(join(helpersIn(record), factsFile(n)), facts(n, `Survey hatch ${n}`));
  }
}

function contents(record: string): Record<string, string> {
  const dir = helpersIn(record);
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => [name, readFileSync(join(dir, name), "utf8")]),
  );
}

describe("a record's helpers brought home (#2867)", () => {
  it("brings 1,500 files home after the conversation, then only what changed", async () => {
    const { sessions, recordDir, copy, sent, orders } = trip(scratchDir("record-helpers-"), NOW);
    seed(sessions, 750);
    await copy.copy();
    expect(readFileSync(join(recordDir, `${SESSION}.jsonl`))).toEqual(
      readFileSync(join(sessions, `${SESSION}.jsonl`)),
    );
    expect(sent[0]).toBe(`${SESSION}.jsonl`);
    await copy.helpersHome();
    expect(Object.keys(contents(recordDir))).toHaveLength(1_500);
    expect(contents(recordDir)).toEqual(contents(sessions));

    const before = { sent: sent.length, orders: orders.length };
    appendFileSync(join(helpersIn(sessions), conversation(7)), line(7, "Two are loose."));
    writeFileSync(join(helpersIn(sessions), factsFile(740)), facts(740, "Survey hatch 740 again"));
    writeFileSync(join(helpersIn(sessions), conversation(900)), line(900, "A new helper."));
    await copy.copy();
    await copy.helpersHome();
    expect(contents(recordDir)).toEqual(contents(sessions));
    expect(sent.slice(before.sent).sort()).toEqual(
      [conversation(7), factsFile(740), conversation(900)].map(
        (name) => `${SESSION}/subagents/${name}`,
      ),
    );
    const named = orders
      .slice(before.orders)
      .flatMap(({ helpers, from }) => (helpers ? [from] : []));
    expect(named.length).toBeGreaterThan(1);
    expect(Math.max(...named.map((from) => from.length))).toBeLessThanOrEqual(
      SESSION_COPY_FROM_MAX,
    );
    expect(new Set(named.flat().map(({ name }) => name)).size).toBe(1_500);
  }, 30_000);

  it("brings the conversation and asks for no helpers of a computer from before the change", async () => {
    const { sessions, recordDir, copy, orders } = trip(scratchDir("record-helpers-old-"), BEFORE);
    seed(sessions, 2);
    await copy.copy();
    await copy.helpersHome();
    await copy.bringHeldHelpers();
    expect(existsSync(join(recordDir, `${SESSION}.jsonl`))).toBe(true);
    expect(orders.filter(({ helpers }) => helpers !== undefined)).toEqual([]);
  });

  it("writes no helper of a record purged at home meanwhile", async () => {
    const { sessions, recordDir, copy } = trip(scratchDir("record-helpers-purged-"), NOW);
    seed(sessions, 3);
    await copy.copy();
    await copy.helpersHome();
    rmSync(recordDir, { recursive: true });
    await copy.bringHeldHelpers();
    expect(existsSync(recordDir)).toBe(false);
  });

  it("brings what helpers there added since with a record left there, and keeps the longer copy here of one that came back shorter", async () => {
    const { sessions, recordDir, copy } = trip(scratchDir("record-helpers-back-"), NOW);
    seed(sessions, 2);
    await copy.copy();
    await copy.helpersHome();
    const grown = line(1, "Hatch 1 has 40 rivets.") + line(1, "It grew here.");
    writeFileSync(join(helpersIn(recordDir), conversation(1)), grown);
    const further = line(0, "Hatch 0 is sealed.");
    appendFileSync(join(helpersIn(sessions), conversation(0)), further);
    writeFileSync(join(helpersIn(sessions), conversation(2)), line(2, "Hatch 2 is new."));
    await copy.copyAgain();
    expect(readFileSync(join(helpersIn(recordDir), conversation(1)), "utf8")).toBe(grown);
    expect(contents(recordDir)).toEqual({ ...contents(sessions), [conversation(1)]: grown });
  });
});
