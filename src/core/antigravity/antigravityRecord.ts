import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ContractStamp, SessionImage } from "../session/session";
import {
  type RefusedUndo,
  type SessionSaveOutcome,
  sessionSaveThread,
} from "../storage/sessionSaveThread";

/**
 * The app's own record of an Antigravity conversation, written as it
 * happens in the Pi session dialect (a `session` header, then `message`
 * entries), so every reader of a rolling session's record - a task's
 * Activity, the replay engine, Observe - reads an Antigravity-served turn
 * as it reads a Pi-served one, through the one reader
 * (`src/core/storage/sessionReader.ts`), with nothing of its own.
 *
 * Antigravity keeps its own conversation store, which Infinitary never
 * reads; this record is built from what the program streams to the client:
 * the prompt as sent, each assistant message's words, thinking and tool
 * calls, and each call's result as a `toolResult` message. The program's
 * own models are labelled under `PROVIDER`.
 *
 * Its entries are saved off the main thread, in order, one save at a time
 * (`sessionSaveThread`). The program goes on whatever the disk does, so
 * entries a save could not write wait and go with the next one, which first
 * takes back what the disk kept of them, and the file never holds an entry
 * before the one it follows.
 */

type Entry = Record<string, unknown>;
type Part =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

/** The Pi session format version the header names (Pi's `CURRENT_SESSION_VERSION`). */
const PI_SESSION_VERSION = 3;

/** The Pi session's contract stamp entry (`FIRSTMATE_CONTRACT_ENTRY`, src/core/pi/session.ts). */
const CONTRACT_ENTRY = "fm-contract";

export type RecordModel = { provider: string; id: string };

export class AntigravityRecord {
  private leaf: string | null = null;
  private open: { parts: Part[]; at: string } | undefined;
  /** Each call of the open message and the ones written: its name, for its result. */
  private readonly calls = new Map<string, string>();
  private stamped: string | null = null;
  /** The lines the save thread was not given yet, oldest first. */
  private unsaved = "";
  /** What a refused save left in the file, for the next one to take back first. */
  private undo: RefusedUndo | undefined;
  private saving: Promise<void> | undefined;
  private saveFailed = false;

  constructor(
    readonly path: string,
    sessionId: string,
    cwd: string,
    private readonly now: () => number = Date.now,
  ) {
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path) || statSync(path).size === 0) {
      this.append({
        type: "session",
        version: PI_SESSION_VERSION,
        id: sessionId,
        timestamp: this.iso(),
        cwd,
      });
    } else {
      this.leaf = lastEntryId(path);
    }
  }

  /** The record of `sessionId` in `dir`: `<sessionId>.jsonl`. */
  static pathIn(dir: string, sessionId: string): string {
    if (!/^[A-Za-z0-9._-]+$/.test(sessionId) || sessionId.startsWith(".")) {
      throw new Error(
        `An Antigravity conversation id this app cannot name a file by: ${sessionId}`,
      );
    }
    return join(dir, `${sessionId}.jsonl`);
  }

  /** The contract that serves the turns after it, once per change. */
  stamp(stamp: ContractStamp | undefined): void {
    if (!stamp) return;
    const key = JSON.stringify(stamp);
    if (key === this.stamped) return;
    this.stamped = key;
    this.entry({ type: "custom", customType: CONTRACT_ENTRY, data: stamp });
  }

  /** A prompt as the model received it; answers its entry's id. */
  user(text: string, images?: readonly SessionImage[]): string {
    this.flush();
    const content: Entry[] = [{ type: "text", text }];
    for (const image of images ?? []) {
      content.push({ type: "image", data: image.data, mimeType: image.mimeType });
    }
    return this.message({ role: "user", content });
  }

  text(delta: string): void {
    const parts = this.parts();
    const last = parts.at(-1);
    if (last?.type === "text") last.text += delta;
    else parts.push({ type: "text", text: delta });
  }

  thinking(delta: string): void {
    const parts = this.parts();
    const last = parts.at(-1);
    if (last?.type === "thinking") last.thinking += delta;
    else parts.push({ type: "thinking", thinking: delta });
  }

  toolCall(id: string, name: string, args: Record<string, unknown>): void {
    this.parts().push({ type: "toolCall", id, name, arguments: args });
    this.calls.set(id, name);
  }

  /** The name a call was recorded under, for its end. */
  toolNameOf(id: string): string {
    return this.calls.get(id) ?? "";
  }

  /** A call's result: the message that asked for it is written first. */
  toolResult(id: string, text: string, isError: boolean): void {
    if (!this.calls.has(id)) return;
    if (this.open?.parts.some((part) => part.type === "toolCall" && part.id === id)) {
      this.flush({ stopReason: "toolUse" });
    }
    this.message({
      role: "toolResult",
      toolCallId: id,
      toolName: this.calls.get(id) ?? "",
      content: [{ type: "text", text }],
      isError,
    });
    this.calls.delete(id);
  }

  /** The turn's end: the open assistant message, with why it stopped. */
  end(stopReason: "stop" | "error" | "aborted" | "length", model?: RecordModel, error?: string) {
    this.flush({
      stopReason,
      ...(model ? { provider: model.provider, model: model.id } : {}),
      ...(error ? { errorMessage: error } : {}),
    });
  }

  /** The open message's words so far: its text parts, joined. */
  openText(): string {
    return (this.open?.parts ?? [])
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  }

  private parts(): Part[] {
    this.open ??= { parts: [], at: this.iso() };
    return this.open.parts;
  }

  private flush(extra: Entry = {}): void {
    const open = this.open;
    this.open = undefined;
    if (!open || open.parts.length === 0) return;
    this.message({ role: "assistant", content: open.parts, ...extra }, open.at);
  }

  private message(body: Entry, at?: string): string {
    return this.entry({
      type: "message",
      message: { ...body, timestamp: Date.parse(at ?? this.iso()) },
    });
  }

  private entry(fields: Entry): string {
    const id = randomBytes(4).toString("hex");
    this.append({ ...fields, id, parentId: this.leaf, timestamp: this.iso() });
    this.leaf = id;
    return id;
  }

  private append(entry: Entry): void {
    this.unsaved += `${JSON.stringify(entry)}\n`;
    this.save();
  }

  /**
   * Resolves once the file holds every entry so far, or a save of them
   * failed, trying again first what an earlier save could not write;
   * undefined when the file holds them all.
   */
  saved(): Promise<void> | undefined {
    this.save();
    return this.saving;
  }

  private save(): void {
    if (this.saving || this.unsaved === "") return;
    const text = this.unsaved;
    this.unsaved = "";
    let done!: (next?: Promise<void>) => void;
    this.saving = new Promise((resolve) => {
      done = resolve;
    });
    const settled = (outcome: SessionSaveOutcome) => {
      this.saving = undefined;
      const failed = "error" in outcome;
      this.undo = failed ? outcome.undo : undefined;
      if (failed) {
        this.unsaved = text + this.unsaved;
        if (!this.saveFailed)
          console.error(`[antigravity] a conversation's record waits: ${outcome.error.message}`);
      } else this.save();
      this.saveFailed = failed;
      done(this.saving);
    };
    try {
      sessionSaveThread().save({ file: this.path, text, undo: this.undo }, settled);
    } catch (error) {
      settled({
        error: error instanceof Error ? error : new Error(String(error)),
        undo: this.undo,
      });
    }
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}

/** The last entry id a record holds, so a reopened conversation keeps its chain. */
function lastEntryId(path: string): string | null {
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      const entry = JSON.parse(lines[index] ?? "") as Entry;
      if (typeof entry.id === "string" && entry.type !== "session") return entry.id;
    } catch {
      // A torn last line is skipped.
    }
  }
  return null;
}
