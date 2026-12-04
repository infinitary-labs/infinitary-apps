import { randomUUID } from "node:crypto";
import {
  WINDOW_RUN_WAIT_MS,
  WINDOW_RUN_WORDS,
  type WindowRunAnswer,
  type WindowRunAsk,
  type WindowRunAsked,
  windowRunAnswerSchema,
} from "@shared/windowRun";

/** The page one ask goes to: a main window's, which hears one live frame. */
export type RunPage = { isDestroyed(): boolean; send(channel: string, payload: unknown): void };

/**
 * Window commands asked from outside the window (`infinitary-axi window`,
 * docs/keyboard.md, "From outside the window"): the shell page of the main
 * window answers each ask by its id, because only the page knows what the
 * window shows, so which commands can run now. One ask goes to one page,
 * the focused main window's else the first; the page's own answer, by the
 * ask's id, resolves it, and an ask the page does not answer in time
 * rejects, since the command may or may not have run.
 */
export class WindowRuns {
  private readonly waiting = new Map<string, (answer: WindowRunAnswer) => void>();

  constructor(
    private readonly options: {
      /** The page to ask: the focused main window's, else the first main window's. */
      page: () => RunPage | undefined;
      /** Waits; a test plays the clock. */
      wait?: (ms: number, then: () => void) => void;
    },
  ) {}

  ask = (ask: WindowRunAsk): Promise<WindowRunAnswer> => {
    const page = this.options.page();
    if (!page || page.isDestroyed()) return Promise.reject(new Error(WINDOW_RUN_WORDS.noPage));
    const asked: WindowRunAsked = { id: randomUUID(), ask };
    return new Promise<WindowRunAnswer>((resolve, reject) => {
      this.waiting.set(asked.id, resolve);
      (this.options.wait ?? ((ms, then) => setTimeout(then, ms).unref?.()))(
        WINDOW_RUN_WAIT_MS,
        () => {
          if (this.waiting.delete(asked.id)) reject(new Error(WINDOW_RUN_WORDS.noAnswer));
        },
      );
      page.send("inf:keyboard:run-asked", asked);
    });
  };

  /** The page's answer; one for an ask not waiting, or one that does not parse, changes nothing. */
  answered(id: string, answer: unknown): void {
    const parsed = windowRunAnswerSchema.safeParse(answer);
    const resolve = this.waiting.get(id);
    if (!resolve || !parsed.success) return;
    this.waiting.delete(id);
    resolve(parsed.data);
  }
}
