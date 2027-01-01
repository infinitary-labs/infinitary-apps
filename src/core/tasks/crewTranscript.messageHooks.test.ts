import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CrewLine } from "@shared/crewTranscript";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ledBy } from "../hooks/messageHooks";
import { redactObserveText } from "../observe/redact";
import { briefText } from "../orchestrator/intentBrief";
import { seedProject } from "../workspace/seedProject";
import { CrewTranscripts, inputNote } from "./crewTranscript";
import { TaskProtocol } from "./taskProtocol";
import { TaskService } from "./taskService";

/**
 * Issue #3579's first part, as the maintainers' review of it asks: a
 * message its crewmate's `UserPromptSubmit` hooks led with their words
 * reads in the Crewmate tab as its own line, matched to the session's read
 * of it, and the hooks' words read as a line of their own that says a hook
 * added them.
 */

const SESSION = "5a1d2c3e-0f00-4bcd-8e11-2a6f0c9d7b10";
const WORKTREE = "/work/meter";
const T0 = Date.parse("2026-10-09T10:00:00.000Z");
const HOOK_WORDS = "Tide table: high water at 06:10.\n\nLow water at 12:25.";
const SHOWN = "A hook added: Tide table: high water at 06:10.\n\nLow water at 12:25.";

/** A user line as a Claude client writes it. */
const prompt = (seconds: number, text: string) => ({
  type: "user",
  sessionId: SESSION,
  uuid: `u${seconds}`,
  timestamp: new Date(T0 + seconds * 1000).toISOString(),
  message: { role: "user", content: text },
});

describe("a message its hooks led, in the Crewmate tab", () => {
  it("reads the first message as the brief and a later one as its sender's, each after a line of its hooks' words", () => {
    const db = freshDatabase();
    seedProject(db, { id: "r1", name: "meter", path: WORKTREE, delivery: "direct-pr", addedAt: 1 });
    const tasks = new TaskService({ db, repos: { get: () => undefined }, now: () => T0 });
    tasks.create({ id: "t1", title: "Fix the meter", prompt: "p", repoId: "r1", status: "active" });
    const row = 7;
    const parts = ["Goal: make the press meter count every press."];
    tasks.recordBrief("t1", parts, row);
    // The first message as the app handed it: the brief, then the context its turn added.
    const context = "\n\nStanding facts: the meter lives in src/meter.";
    const first = `${briefText(parts)}${context}`;
    tasks.turns.notePromptContext("t1", [row], first, context.length);
    tasks.turns.notePromptRows("t1", [row], inputNote(first, "id:u1"));
    const later = "Count the long presses too.";
    tasks.turns.recordSteer("t1", {
      decision: null,
      cardId: null,
      inboxId: row + 1,
      text: later,
      actor: "firstmate",
      outcome: "mid-turn",
      via: "tool",
    });
    tasks.turns.notePromptRows("t1", [row + 1], inputNote(later, "id:u31"));

    const root = scratchDir("infinitary-crew-transcript-");
    const dir = join(root, "t1", "sessions");
    mkdirSync(dir, { recursive: true });
    const transcripts = new CrewTranscripts({
      recordDirOf: (taskId) => join(root, taskId, "sessions"),
    });
    writeFileSync(
      join(dir, `${SESSION}.jsonl`),
      `${[prompt(1, ledBy([HOOK_WORDS], first)), prompt(31, ledBy([HOOK_WORDS], later))]
        .map((line) => JSON.stringify(line))
        .join("\n")}\n`,
    );
    const protocol = new TaskProtocol({
      tasks,
      repos: { get: () => undefined },
      cards: { listOpen: () => [], snapshot: () => [] },
      broadcastEvent: () => {},
      emit: () => {},
      now: () => T0,
      coalesceMs: 0,
      transcript: transcripts,
    });
    const lines: CrewLine[] = protocol.crewmate("t1").lines;
    protocol.dispose();

    expect(
      lines.map((line) =>
        line.kind === "sent"
          ? { kind: line.kind, from: line.from, text: line.text, at: line.at }
          : line.kind === "brief"
            ? { kind: line.kind, text: line.text }
            : { kind: line.kind },
      ),
    ).toEqual([
      { kind: "sent", from: "app", text: SHOWN, at: T0 + 1000 },
      { kind: "brief", text: redactObserveText(first) },
      { kind: "sent", from: "app", text: SHOWN, at: T0 + 31_000 },
      { kind: "sent", from: "firstmate", text: later, at: T0 + 31_000 },
    ]);
    db.close();
  });
});
