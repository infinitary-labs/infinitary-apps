import type { GateAction, GateVerdict } from "@shared/actionGate";
import type { HookRun } from "@shared/hooks";
import { describe, expect, it } from "vitest";
import { fakeSession } from "../../../tests/helpers/fakeSession";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { actionKey } from "../policy/actionOrder";
import { type MessageHooksAt, withMessageHooks } from "./messageHooks";

/**
 * Issue #3579's approved plan, with the captain's answer on what a block
 * does, "Add words only: a block is recorded, and the message still reaches
 * the crewmate": every brief, delivered message and steer reaches the
 * crewmate whatever a person's hook at that message answers, on every
 * runtime, each hook a real command through the system shell. What a way
 * adds, and whether it is recorded, is typed here from Claude Code's hook
 * reference and the plan's words, never asked of the code.
 */

const work = scratchDir("inf-message-hooks-bounded-");
const shellOnly = process.platform === "win32";

const WORDS = "Memory: ok. The release branch is practice-2";
const REASON = "prompts may not name a customer";

/** `says` is what the timeline's line holds of a way that is recorded, where the way itself wrote it. */
type Way = {
  name: string;
  adds?: string;
  recorded: boolean;
  says?: string;
  hook: Partial<HookRun>;
};

const exits = (code: number, words = "") =>
  words ? `cat >/dev/null; echo '${words}' >&2; exit ${code}` : `cat >/dev/null; exit ${code}`;
const prints = (out: string) => `cat >/dev/null; echo '${out}'`;

const WAYS: readonly Way[] = [
  { name: "passes in silence", recorded: false, hook: { parts: [exits(0)] } },
  { name: "prints plain text", adds: WORDS, recorded: false, hook: { parts: [prints(WORDS)] } },
  {
    name: "answers additionalContext",
    adds: WORDS,
    recorded: false,
    hook: {
      parts: [prints(JSON.stringify({ hookSpecificOutput: { additionalContext: WORDS } }))],
    },
  },
  { name: "exits 1", recorded: true, says: REASON, hook: { parts: [exits(1, REASON)] } },
  { name: "exits 2", recorded: true, says: REASON, hook: { parts: [exits(2, REASON)] } },
  {
    name: "answers block",
    recorded: true,
    says: REASON,
    hook: { parts: [prints(JSON.stringify({ decision: "block", reason: REASON }))] },
  },
  {
    name: "answers continue false",
    recorded: true,
    says: REASON,
    hook: { parts: [prints(JSON.stringify({ continue: false, stopReason: REASON }))] },
  },
  {
    name: "has no kept copy here",
    recorded: true,
    hook: {
      parts: [{ file: 0 }],
      files: [{ sha256: "a".repeat(64), name: "recall.sh", exec: true }],
    },
  },
  {
    name: "cannot run as written",
    recorded: true,
    says: "not an absolute path",
    hook: { refuse: "its script is not an absolute path" },
  },
  { name: "cannot start", recorded: true, hook: { parts: ["/nonexistent/recall-hook"] } },
  { name: "runs past its limit", recorded: true, hook: { timeout: 1, parts: ["sleep 20"] } },
];

const RUNTIMES = ["claude", "pi", "antigravity"] as const;
type Runtime = (typeof RUNTIMES)[number];

/** A message and the way it reaches the session, with whether its own words run the message hooks. */
type Entry = {
  name: string;
  words: boolean;
  send: (session: ReturnType<typeof withMessageHooks>, text: string) => Promise<unknown>;
  handed: (inner: ReturnType<typeof fakeSession>) => string[];
};

const prompted = (inner: ReturnType<typeof fakeSession>) => inner.prompts.map(({ text }) => text);
const steered = (inner: ReturnType<typeof fakeSession>) => inner.steers.map(({ text }) => text);

const ENTRIES: readonly Entry[] = [
  {
    name: "a brief",
    words: true,
    send: (session, text) => {
      void session.prompt(text, undefined, undefined, text);
      return Promise.resolve();
    },
    handed: prompted,
  },
  {
    name: "a delivered message",
    words: true,
    send: (session, text) => {
      void session.promptOrJoin?.(text, undefined, "rows:7", text);
      return Promise.resolve();
    },
    handed: prompted,
  },
  {
    name: "a steer",
    words: true,
    send: (session, text) => session.steer(text, undefined, "rows:8", text),
    handed: steered,
  },
  {
    name: "the app's own note",
    words: false,
    send: (session, text) => session.steer(text),
    handed: steered,
  },
];

type Case = {
  entry: Entry;
  ways: readonly Way[];
  runtime: Runtime;
};

function hookOf(way: Way, index: number): HookRun {
  return {
    id: `${index}-${way.name}`,
    name: `Claude Code user settings: ${way.name}`,
    event: "UserPromptSubmit",
    matcher: "",
    timeout: 30,
    parts: [],
    files: [],
    ...way.hook,
  };
}

const MESSAGE = "Check the practice release before the Friday cut.";

/** Sends one message past these hooks: what the session was handed, and what the timeline kept. */
async function take({ entry, ways, runtime }: Case) {
  const kept: GateAction[] = [];
  const at: MessageHooksAt = {
    hooks: {
      runs: () => ways.map((way, index) => hookOf(way, index)),
      context: { copies: undefined, owner: "t1" },
    },
    cwd: work,
    runtime,
    // The home refuses every ask, as no hook line is a stop: the message goes on regardless.
    ask: async (action): Promise<GateVerdict> => {
      kept.push(action);
      return { run: false, step: "hook", key: actionKey(action) };
    },
  };
  const inner = fakeSession({ sessionId: "conv-1", recordPath: "/tmp/conv-1.jsonl" });
  const session = withMessageHooks(inner, at);
  let threw: string | undefined;
  try {
    await entry.send(session, MESSAGE);
  } catch (error) {
    threw = (error as Error).message;
  }
  // Every hook either ends or is stopped at its own limit, well inside the poll's.
  await expect.poll(() => entry.handed(inner).length, { timeout: 10_000 }).toBeGreaterThan(0);
  await expect
    .poll(() => kept.length, { timeout: 5_000 })
    .toBe(ways.some((way) => way.recorded) && entry.words ? 1 : 0);
  inner.settle();
  return { handed: entry.handed(inner), kept, threw };
}

/** Every case that broke the rule, in words, a few at a time so no hook's own limit is spent waiting for a processor. */
async function broken(cases: readonly Case[]): Promise<string[]> {
  const wrong: string[] = [];
  const queue = [...cases];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { entry, ways, runtime } = next;
      const label = `${entry.name} / ${ways.map((way) => `hook ${way.name}`).join(" + ")} / ${runtime}`;
      let result: Awaited<ReturnType<typeof take>>;
      try {
        result = await take(next);
      } catch (error) {
        wrong.push(`${label}: ${(error as Error).message}`);
        continue;
      }
      const { handed, kept, threw } = result;
      // The app's own note runs no hook and goes at once.
      const adds = entry.words ? ways.flatMap((way) => (way.adds ? [way.adds] : [])) : [];
      const expected = adds.length
        ? `${adds.map((words) => `A hook added: ${words}\n(End of what the hook added.)`).join("\n\n")}\n\n${MESSAGE}`
        : MESSAGE;
      if (threw) wrong.push(`${label}: threw ${threw}`);
      if (handed.length !== 1) wrong.push(`${label}: handed ${handed.length} times`);
      if (handed[0] !== expected) wrong.push(`${label}: handed ${JSON.stringify(handed[0])}`);
      const recorded = entry.words ? ways.filter((way) => way.recorded) : [];
      const note = kept[0]?.hook;
      if (recorded.length > 0) {
        const names = recorded.map((way) => hookOf(way, 0).name);
        if (note?.answer !== "note" || note.name !== names.join(", "))
          wrong.push(`${label}: kept ${JSON.stringify(note)}`);
        for (const way of recorded)
          if (way.says && !note?.words.includes(way.says))
            wrong.push(`${label}: the line reads ${JSON.stringify(note?.words)}`);
        if (kept[0]?.runtime !== runtime || kept[0]?.tool !== "UserPromptSubmit")
          wrong.push(`${label}: kept for ${kept[0]?.runtime} at ${kept[0]?.tool}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 12 }, worker));
  return wrong;
}

describe.skipIf(shellOnly)("a message to a crewmate with message hooks", () => {
  it("always reaches the crewmate once, led only by the words a hook added, whatever one hook answers", async () => {
    const cases = RUNTIMES.flatMap((runtime) =>
      ENTRIES.flatMap((entry) => WAYS.map((way): Case => ({ entry, ways: [way], runtime }))),
    );
    expect(cases).toHaveLength(3 * 4 * 11);
    expect(await broken(cases)).toEqual([]);
  }, 30_000);
});
