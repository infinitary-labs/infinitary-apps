import { randomUUID } from "node:crypto";
import {
  OWN_WINDOW_WORDS,
  type OwnWindowAnswer,
  type OwnWindowAsk,
  type OwnWindowAsked,
} from "@shared/ownWindow";
import type { BrowserViewer } from "./browser/browserViews";

export const PANEL_CAPTURE_REPLY_LIMIT_MS = 60_000;

type Kind = OwnWindowAsk["kind"];
type AnswerOf<K extends Kind> = Extract<OwnWindowAnswer, { kind: K }>;
type Waiting = {
  kind: Kind;
  window: BrowserViewer;
  resolve: (answer: OwnWindowAnswer) => void;
  reject: (error: Error) => void;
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
  private capturePanel = false;
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly send: (asked: OwnWindowAsked) => void) {}

  /** The window says it is open, on the connection that asked; it is forgotten when that connection drops. */
  here(window: BrowserViewer, capturePanel = false): void {
    this.capturePanel = capturePanel;
    if (this.window === window) return;
    for (const [id, ask] of this.waiting) {
      if (ask.kind !== "capture-panel") continue;
      this.waiting.delete(id);
      ask.reject(new Error(OWN_WINDOW_WORDS.windowLeft));
    }
    this.window = window;
    window.onGone(() => {
      if (this.window !== window) return;
      this.window = null;
      this.capturePanel = false;
      for (const [id, ask] of this.waiting) {
        this.waiting.delete(id);
        ask.reject(new Error(OWN_WINDOW_WORDS.windowLeft));
      }
    });
  }

  open(): boolean {
    return this.window !== null;
  }

  /** Asks the window one thing; rejects in plain words when none is open, it leaves, or it could not. */
  async ask<K extends Kind>(ask: Extract<OwnWindowAsk, { kind: K }>): Promise<AnswerOf<K>> {
    const window = this.window;
    if (!window) throw new Error(OWN_WINDOW_WORDS.noWindow);
    if (ask.kind === "capture-panel" && !this.capturePanel)
      throw new Error(OWN_WINDOW_WORDS.captureUnavailable);
    const id = randomUUID();
    const answered = new Promise<OwnWindowAnswer>((resolve, reject) => {
      const timer =
        ask.kind === "capture-panel"
          ? setTimeout(() => {
              this.waiting.delete(id);
              reject(new Error(OWN_WINDOW_WORDS.captureTimedOut));
            }, PANEL_CAPTURE_REPLY_LIMIT_MS)
          : undefined;
      timer?.unref?.();
      this.waiting.set(id, {
        kind: ask.kind,
        window,
        resolve: (answer) => {
          if (timer) clearTimeout(timer);
          resolve(answer);
        },
        reject: (error) => {
          if (timer) clearTimeout(timer);
          reject(error);
        },
      });
    });
    try {
      this.send({ id, ask });
    } catch (error) {
      const waiting = this.waiting.get(id);
      this.waiting.delete(id);
      waiting?.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const answer = await answered;
    if (answer.kind === "failed") throw new Error(answer.message);
    return answer as AnswerOf<K>;
  }

  /** The window's answer to one ask; an answer to none, or of another kind, changes nothing. */
  answer(id: string, answer: OwnWindowAnswer, window?: BrowserViewer): void {
    const ask = this.waiting.get(id);
    if (
      !ask ||
      (ask.kind === "capture-panel" && ask.window !== window) ||
      (answer.kind !== "failed" && answer.kind !== ask.kind)
    )
      return;
    this.waiting.delete(id);
    ask.resolve(answer);
  }
}
