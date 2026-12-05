import { randomUUID } from "node:crypto";
import {
  OWN_WINDOW_WORDS,
  type OwnWindowAnswer,
  type OwnWindowAsk,
  type OwnWindowAsked,
} from "@shared/ownWindow";
import type { BrowserViewer } from "./browser/browserViews";
import { type ContractChangeName, listsChange } from "./connection/contractChanges";

type Kind = OwnWindowAsk["kind"];
type AnswerOf<K extends Kind> = Extract<OwnWindowAnswer, { kind: K }>;
type Waiting = {
  kind: Kind;
  target: BrowserViewer;
  resolve: (answer: OwnWindowAnswer) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

export type OwnWindowAskOptions = {
  /** Maximum time to wait for the window's answer before rejecting. */
  timeoutMs?: number;
  /** Plain error message used when `timeoutMs` elapses. */
  timeoutMessage?: string;
};

/**
 * This computer's window, as a first mate a command started reaches it
 * (docs/run.md, "The window opened beside it"). That first mate has no
 * desktop: what only a program in the person's own session can do, it asks
 * of the window opened beside it, over the window's own connection, and
 * the window answers from its own program. With no window open there is
 * nobody to ask, which each caller says in its own plain words.
 */
export class OwnWindow {
  private window: BrowserViewer | null = null;
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly send: (asked: OwnWindowAsked) => void) {}

  /** The window says it is open, on the connection that asked; it is forgotten when that connection drops. */
  here(window: BrowserViewer): void {
    if (this.window === window) return;
    this.window = window;
    window.onGone(() => {
      if (this.window === window) this.window = null;
      for (const [id, ask] of this.waiting) {
        if (ask.target !== window) continue;
        this.waiting.delete(id);
        if (ask.timer) clearTimeout(ask.timer);
        ask.reject(new Error(OWN_WINDOW_WORDS.windowLeft));
      }
    });
  }

  open(): boolean {
    return this.window !== null;
  }

  /** Number of pending asks awaiting an answer from a registered window. */
  get pendingCount(): number {
    return this.waiting.size;
  }

  /**
   * Whether the connected local window advertises `change` in its hello.
   * An in-process viewer without `changes` is treated as current; a connected
   * wire viewer always carries its list (possibly empty for an older build).
   */
  has(change: ContractChangeName): boolean {
    return (
      this.window !== null &&
      (this.window.changes === undefined || listsChange(this.window.changes, change))
    );
  }

  /** Asks the window one thing; rejects in plain words when none is open, it leaves, times out, or fails. */
  async ask<K extends Kind>(
    ask: Extract<OwnWindowAsk, { kind: K }>,
    options?: OwnWindowAskOptions,
  ): Promise<AnswerOf<K>> {
    const target = this.window;
    if (!target) throw new Error(OWN_WINDOW_WORDS.noWindow);
    const id = randomUUID();
    const answered = new Promise<OwnWindowAnswer>((resolve, reject) => {
      const entry: Waiting = { kind: ask.kind, target, resolve, reject };
      if (options?.timeoutMs !== undefined) {
        entry.timer = setTimeout(() => {
          if (!this.waiting.delete(id)) return;
          reject(new Error(options.timeoutMessage ?? OWN_WINDOW_WORDS.captureTimedOut));
        }, options.timeoutMs);
        entry.timer.unref?.();
      }
      this.waiting.set(id, entry);
    });
    const asked: OwnWindowAsked = { id, ask };
    if (ask.kind === "capture-panel" && target.live) {
      if (!target.live("inf:own-window:ask", asked)) {
        const entry = this.waiting.get(id);
        this.waiting.delete(id);
        if (entry?.timer) clearTimeout(entry.timer);
        throw new Error(OWN_WINDOW_WORDS.windowLeft);
      }
    } else {
      this.send(asked);
    }
    const answer = await answered;
    if (answer.kind === "failed") throw new Error(answer.message);
    return answer as AnswerOf<K>;
  }

  /** The window's answer to one ask; only the asked connection may answer it. */
  answer(id: string, answer: OwnWindowAnswer, from: BrowserViewer): void {
    const ask = this.waiting.get(id);
    if (!ask || ask.target !== from || (answer.kind !== "failed" && answer.kind !== ask.kind))
      return;
    this.waiting.delete(id);
    if (ask.timer) clearTimeout(ask.timer);
    ask.resolve(answer);
  }
}
