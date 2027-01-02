import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookRun } from "@shared/hooks";
import { afterAll, describe, expect, it } from "vitest";
import { fakeSession } from "../../../tests/helpers/fakeSession";
import type { SessionEvent } from "../session/session";
import { HOOK_CONTEXT_MAX, messageAnswer } from "./hookWire";
import { type MessageHooksAt, withMessageHooks } from "./messageHooks";

/**
 * Issue #3579, as its approved plan builds it with the captain's answer
 * "Add words only: a block is recorded, and the message still reaches the
 * crewmate", in the first part the maintainers asked for: a crewmate's
 * `UserPromptSubmit` hooks run on each message's own words and what they
 * print leads the message the crewmate reads, in the order the messages
 * came, and no message is lost to a hook. Each hook is a real shell command
 * reading Claude Code's input.
 */

const work = mkdtempSync(join(tmpdir(), "inf-message-hooks-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** The line that ends one hook's words, as the crewmate reads it. */
const ENDS = "\n(End of what the hook added.)";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function hook(id: string, event: HookRun["event"], line: string): HookRun {
  return {
    id,
    name: `Claude Code user settings: ${id}`,
    event,
    matcher: "",
    timeout: 10,
    parts: [line],
    files: [],
  };
}

/** Prints words on exit 0 and keeps its input where the test reads it. */
function saying(id: string, event: HookRun["event"], words: string) {
  return hook(id, event, `cat > ${join(work, `${id}.json`)}; echo "${words}"`);
}

const inputOf = (id: string) =>
  JSON.parse(readFileSync(join(work, `${id}.json`), "utf8")) as Record<string, unknown>;

/** The hooks at a message, in the test's folder; no line goes on a timeline. */
function at(runs: HookRun[]): MessageHooksAt {
  return {
    hooks: { runs: () => runs, context: { copies: undefined, owner: "task-1" } },
    cwd: work,
    runtime: "pi",
  };
}

describe("a message hook's answer", () => {
  it("cuts one hook's words at 10,000 characters, as Claude Code does", () => {
    const answer = messageAnswer({ ran: true, code: 0, stdout: "x".repeat(25_000), stderr: "" });
    expect(answer.kind).toBe("context");
    const words = answer.kind === "context" ? answer.words : "";
    expect(words).toHaveLength(HOOK_CONTEXT_MAX);
    expect(words.endsWith("[cut: 25000 characters]")).toBe(true);
  });
});

describe("a session with its message hooks", () => {
  it("leads the prompt with the words its hooks added, and its read names the words handed", async () => {
    const inner = fakeSession({ sessionId: "conv-2" });
    const session = withMessageHooks(inner, at([saying("ask", "UserPromptSubmit", "Memory: ok")]));
    const heard: SessionEvent[] = [];
    session.subscribe((event) => heard.push(event));
    const served = "Standing facts.\n\nGoal: fix the keel";
    void session.prompt(served, undefined, "rows:1", "fix the keel");
    await expect.poll(() => inner.prompts.length).toBe(1);
    expect(inner.prompts[0]?.text).toBe(`A hook added: Memory: ok${ENDS}\n\n${served}`);
    expect(inputOf("ask")).toMatchObject({ prompt: "fix the keel", session_id: "conv-2" });
    inner.emit({
      type: "input_read",
      textSha256: sha256(inner.prompts[0]?.text ?? ""),
      order: "rows:1",
    });
    expect(heard).toEqual([{ type: "input_read", textSha256: sha256(served), order: "rows:1" }]);
    inner.settle();
  });

  // The maintainers' review of part 1: the crewmate reads where a hook's words end, so a hook
  // that prints several paragraphs never reads as the message's own last ones.
  it("marks where each hook's words end, words of several paragraphs included", async () => {
    const inner = fakeSession();
    const session = withMessageHooks(
      inner,
      at([
        hook(
          "notes",
          "UserPromptSubmit",
          "cat >/dev/null; printf 'Keel first.\\n\\nMast after.\\n'",
        ),
      ]),
    );
    void session.prompt("Goal: fix the keel", undefined, undefined, "fix the keel");
    await expect.poll(() => inner.prompts.length).toBe(1);
    expect(inner.prompts[0]?.text).toBe(
      "A hook added: Keel first.\n\nMast after.\n(End of what the hook added.)\n\nGoal: fix the keel",
    );
    inner.settle();
  });

  // The review of this change: the app's own input into a running turn goes
  // ahead of the steers still queued (`ModelSession.steerFirst`), so the
  // turn's next request reads the note after a fold.
  it("sends the app's own steer at once, ahead of a steer still waiting on its hook", async () => {
    const inner = fakeSession();
    const place = at([
      hook("slow", "UserPromptSubmit", `cat >/dev/null; sleep 0.5; echo "Memory: ok"`),
    ]);
    const session = withMessageHooks(inner, place);
    const steered = session.steer(
      "count the long presses",
      undefined,
      undefined,
      "count the long presses",
    );
    await session.steer("The conversation was folded.");
    expect(inner.steers.map((steer) => steer.text)).toEqual(["The conversation was folded."]);
    await steered;
    expect(inner.steers.map((steer) => steer.text)).toEqual([
      "The conversation was folded.",
      `A hook added: Memory: ok${ENDS}\n\ncount the long presses`,
    ]);
  });

  it("gives a steer the turn never took back as it was handed, without the words hooks added", async () => {
    const inner = fakeSession();
    const session = withMessageHooks(inner, at([saying("ask", "UserPromptSubmit", "Memory: ok")]));
    void session.prompt("the brief", undefined, undefined, "the brief");
    await expect.poll(() => inner.prompts.length).toBe(1);
    inner.holdSteers();
    await session.steer("count the long presses", undefined, undefined, "count the long presses");
    expect(inner.steers[0]?.text).toBe(`A hook added: Memory: ok${ENDS}\n\ncount the long presses`);
    inner.settle();
    await expect.poll(() => inner.isStreaming()).toBe(false);
    expect(session.takeUndeliveredSteers()).toEqual(["count the long presses"]);
  });

  it("keeps two steers in the order they came, though the first one's hook answers last", async () => {
    const inner = fakeSession();
    const slow = hook(
      "slow",
      "UserPromptSubmit",
      `input=$(cat); case "$input" in *first*) sleep 0.5;; esac; echo seen`,
    );
    const session = withMessageHooks(inner, at([slow]));
    await Promise.all([
      session.steer("first steer", undefined, undefined, "first"),
      session.steer("second steer", undefined, undefined, "second"),
    ]);
    expect(inner.steers.map((steer) => steer.text)).toEqual([
      `A hook added: seen${ENDS}\n\nfirst steer`,
      `A hook added: seen${ENDS}\n\nsecond steer`,
    ]);
  });

  it("hands a prompt stopped while its hooks ran back unread, never to the session", async () => {
    const inner = fakeSession();
    const session = withMessageHooks(
      inner,
      at([hook("slow", "UserPromptSubmit", "cat >/dev/null; sleep 5")]),
    );
    const asked = session.promptOrJoin?.("the brief", undefined, undefined, "the brief");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await session.abort();
    expect(await asked).toBe("unread");
    expect(session.hasUnreadPrompt?.()).toBe(true);
    expect(inner.prompts).toEqual([]);
  });
});
