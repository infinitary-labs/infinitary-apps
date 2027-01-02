/**
 * Outside issue #2867, the rule from its plan: once part of a helper's
 * conversation is in the record, no later copy, cleanup by Claude Code,
 * account move or restart shortens or changes it; only the removal of words
 * from outside and a purge may. Beside it, what the copy is for: after a
 * copy, the record holds all Claude Code's file added to it.
 *
 * A bounded check on the real store, copier and copy pass over real files:
 * every order of up to `BOUND` of the steps below, from a record without
 * the helper and from one that holds part of it. What the record may hold
 * after each step is worked out from the rule and the files before the step.
 */
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { SessionCopyThread, sessionCopierCore } from "./sessionCopyThread";
import { helperFile, helpersFolder, helpersOf, inHelpersFolder } from "./sessionHelpers";
import { SessionRecordStore } from "./sessionRecordStore";

const SESSION = "5b0c7a52-3d4e-4f60-8a71-92b3c4d5e6f7";
const HELPER = "agent-a1b2c3d4e5f607182.jsonl";
const PASSAGE = "<<outside google-data>>Table for four at eight.<</outside>>";
const NOTE = "[Google content deleted]";
const BOUND = 4;

const STEPS = [
  /** The helper writes on: a line, which a copy may find half written. */
  "grow",
  /** The session's copy pass. */
  "copy",
  /** Claude Code removes its file of the helper for its age. */
  "cleanup",
  /** The file at Claude Code's path is another, shorter or longer. */
  "other shorter",
  "other longer",
  /** The session goes on under another account's folder, the folder it left looked at once more. */
  "move",
  /** The app quits and starts again. */
  "restart",
  /** Words from outside are removed, from the record and every Claude folder. */
  "remove words",
  "purge",
] as const;
type Step = (typeof STEPS)[number];

/** The copier with its thread stood in for by this one, running the thread's own code. */
const copierHere = () =>
  new SessionCopyThread((events) => ({
    post: (ask) =>
      queueMicrotask(() => {
        const core = sessionCopierCore(fs);
        events.answered({
          id: ask.id,
          outcome: core[ask.run ?? "pass"](ask.source, ask.target, ask.main as string),
        });
      }),
  }));

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined);

/** Writes the file, or removes it for undefined. */
function put(file: string, text: string | undefined): void {
  if (text === undefined) fs.rmSync(file, { force: true });
  else fs.writeFileSync(file, text);
}

/** All a step reads: the helper's file in both accounts' folders and in the record, and the rest. */
type State = {
  clients: [string | undefined, string | undefined];
  account: 0 | 1;
  record: string | undefined;
  /** The record's own copy of the session stands. */
  main: boolean;
  lines: number;
};

describe("a helper's conversation in the record", () => {
  it(`is never shortened or changed by a copy, a cleanup, a move or a restart, in every order of ${BOUND} steps`, async () => {
    const dir = scratchDir("infinitary-helper-rule-");
    const transcripts = [0, 1].map((n) =>
      join(dir, `account-${n}`, "projects", "-work", `${SESSION}.jsonl`),
    ) as [string, string];
    const records = join(dir, "crewmates", "t1", "sessions");
    const main = join(records, `${SESSION}.jsonl`);
    const kept = join(helpersFolder(main), HELPER);
    const client = (n: 0 | 1) => join(helpersFolder(transcripts[n]), HELPER);
    for (const transcript of transcripts)
      fs.mkdirSync(helpersFolder(transcript), { recursive: true });

    /** The files as a step found them, put back for each step tried from there. */
    const restore = (state: State) => {
      put(client(0), state.clients[0]);
      put(client(1), state.clients[1]);
      if (state.main) {
        fs.mkdirSync(helpersFolder(main), { recursive: true });
        fs.writeFileSync(main, "{}\n");
        put(kept, state.record);
      } else fs.rmSync(records, { recursive: true, force: true });
    };
    const line = (n: number) => `{"n":${n},"text":"${n === 0 ? PASSAGE : `Row ${n}`}"}\n`;
    const scrubbed = (text: string | undefined) => text?.replace(PASSAGE, NOTE);

    /** Runs a step on the files and answers the state after it. */
    async function run(step: Step, before: State, store: { at: SessionRecordStore }) {
      const { account } = before;
      const own = before.clients[account];
      let { lines } = before;
      let next = account;
      if (step === "grow") put(client(account), (own ?? "") + line(lines++));
      else if (step === "copy") await store.at.mirrorHelpers(SESSION, transcripts[account]);
      else if (step === "cleanup") put(client(account), undefined);
      else if (step === "other shorter") put(client(account), '{"o":1}\n');
      else if (step === "other longer") put(client(account), '{"other":"run"}\n'.repeat(12));
      else if (step === "move") {
        next = account === 0 ? 1 : 0;
        await store.at.mirrorHelpers(SESSION, transcripts[account]);
      } else if (step === "restart") store.at = new SessionRecordStore(records, copierHere());
      else if (step === "remove words") {
        for (const file of [client(0), client(1), kept]) put(file, scrubbed(read(file)));
      } else fs.rmSync(records, { recursive: true, force: true });
      return {
        clients: [read(client(0)), read(client(1))],
        account: next,
        record: read(kept),
        main: fs.existsSync(main),
        lines,
      } satisfies State;
    }

    let cases = 0;
    const visit = async (before: State, path: readonly Step[], kept: SessionRecordStore) => {
      if (path.length === BOUND) return;
      for (const step of STEPS) {
        restore(before);
        const store = { at: kept };
        const after = await run(step, before, store);
        const order = [...path, step].join(" > ");
        const held = before.record;
        const source = before.clients[before.account];
        // The two steps that may change it, which this check itself writes.
        const may = step === "purge" || step === "remove words";
        if (held !== undefined && !may)
          expect(after.record?.startsWith(held), `${order}: it was ${held}`).toBe(true);
        if (step === "copy" || step === "move") {
          if (!before.main) expect(after.record, `${order}: a purged record`).toBeUndefined();
          else if (source !== undefined && source.startsWith(held ?? ""))
            expect(after.record, `${order}: all of it`).toBe(source);
          else expect(after.record, `${order}: nothing that fits`).toBe(held);
        }
        cases += 1;
        await visit(after, [...path, step], store.at);
      }
    };
    const whole = line(0) + line(1);
    for (const start of [
      { clients: [line(0), undefined], record: undefined },
      { clients: [whole, undefined], record: whole.slice(0, -9) },
    ] satisfies Pick<State, "clients" | "record">[])
      await visit(
        { ...start, account: 0, main: true, lines: 2 },
        [],
        new SessionRecordStore(records, copierHere()),
      );
    const each = STEPS.length;
    expect(cases).toBe(2 * ((each ** (BOUND + 1) - each) / (each - 1)));
  }, 60_000);

  it("is copied with its facts file and nothing else of the folder, a changed facts file whole", async () => {
    const dir = scratchDir("infinitary-helper-facts-");
    const transcript = join(dir, "client", `${SESSION}.jsonl`);
    const records = join(dir, "sessions");
    const from = helpersFolder(transcript);
    const to = helpersFolder(join(records, `${SESSION}.jsonl`));
    fs.mkdirSync(join(from, "model-calls"), { recursive: true });
    fs.mkdirSync(records);
    fs.writeFileSync(join(records, `${SESSION}.jsonl`), "{}\n");
    fs.writeFileSync(join(from, HELPER), "{}\n");
    const factsName = HELPER.replace(".jsonl", ".meta.json");
    fs.writeFileSync(join(from, factsName), '{"description":"Survey the hatch"}');
    fs.writeFileSync(join(from, "model-calls", "calls.jsonl"), "{}\n");
    fs.writeFileSync(join(from, "notes.txt"), "not a helper's");
    const store = new SessionRecordStore(records, copierHere());
    expect(await store.mirrorHelpers(SESSION, transcript)).toMatchObject({ copied: 2, failed: 0 });
    expect(fs.readdirSync(to).sort()).toEqual([HELPER, factsName]);
    expect(await store.mirrorHelpers(SESSION, transcript)).toMatchObject({ copied: 0 });
    expect(helpersOf(join(records, `${SESSION}.jsonl`))).toEqual({ count: 1, folder: to });

    fs.writeFileSync(join(from, factsName), '{"description":"Hatch"}');
    fs.utimesSync(join(from, factsName), new Date(), new Date(Date.now() + 5_000));
    await store.mirrorHelpers(SESSION, transcript);
    expect(read(join(to, factsName))).toBe('{"description":"Hatch"}');
  });

  it("is named apart from every other file of a record", () => {
    expect(helperFile(`${SESSION}/subagents/${HELPER}`)).toEqual({
      session: SESSION,
      kind: "conversation",
    });
    expect(helperFile(`${SESSION}.jsonl`)).toBeUndefined();
    expect(helperFile(`${SESSION}/subagents/model-calls/${HELPER}`)).toBeUndefined();
    expect(helperFile(`${SESSION}/tool-results/${HELPER}`)).toBeUndefined();
    expect(helperFile(`${SESSION}/subagents/${HELPER}/${HELPER}`)).toBeUndefined();
    expect(inHelpersFolder(`${SESSION}/subagents`)).toBe(true);
    expect(inHelpersFolder("staged/skills")).toBe(false);
  });

  it("waits behind every conversation's own copy, and a copy asked while hundreds wait runs next", async () => {
    const dir = scratchDir("infinitary-helper-line-");
    const transcript = join(dir, "client", `${SESSION}.jsonl`);
    const main = join(dir, "sessions", `${SESSION}.jsonl`);
    fs.mkdirSync(helpersFolder(transcript), { recursive: true });
    fs.mkdirSync(join(dir, "sessions"));
    fs.writeFileSync(main, "{}\n");
    fs.writeFileSync(transcript, "{}\n{}\n");
    for (let n = 0; n < 300; n++)
      fs.writeFileSync(join(helpersFolder(transcript), `agent-a${n}.jsonl`), "{}\n");
    const handed: string[] = [];
    let underWay = () => {};
    const several = new Promise<void>((resolve) => {
      underWay = resolve;
    });
    const inner = sessionCopierCore(fs);
    const thread = new SessionCopyThread((events) => ({
      post: (ask) => {
        handed.push(ask.source);
        if (handed.length === 4) underWay();
        setImmediate(() =>
          events.answered({
            id: ask.id,
            outcome: inner[ask.run ?? "pass"](ask.source, ask.target, ask.main as string),
          }),
        );
      },
    }));
    const helpers = thread.helpers(helpersFolder(transcript), helpersFolder(main), main);
    await several;
    const before = handed.length;
    expect(await thread.pass(transcript, main)).toEqual({ kind: "copied", bytes: 6 });
    expect(handed.indexOf(transcript)).toBe(before);
    expect(handed.length).toBeLessThan(300);
    expect(await helpers).toMatchObject({ copied: 300, failed: 0, diverged: 0 });
  });
});
