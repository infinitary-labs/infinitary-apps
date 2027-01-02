import type { ChangeFileLines, ChangeHunk } from "../../../src/shared/changeLines";

/**
 * One file's lines as they come from the computer, an answer at a time (docs/card-authoring.md, "Reading a change's
 * lines"). Each answer goes on where the last one ended, one ask at a time, so every line shows once and in order. An
 * ask that fails keeps what came before it, and asking again goes on from the same place.
 */

/** What stands after the lines read so far: an ask under way, or why there is no more to show yet. */
export type Standing = "reading" | "failed" | "large" | { computer?: string };

export type LinesView = { pages: readonly ChangeHunk[][]; next: number | null; standing: Standing | null };

export class LinePages {
  #pages: ChangeHunk[][] = [];
  #next: number | null = 0;
  #standing: Standing | null = null;
  #closed = false;
  readonly #ask: (from: number) => Promise<ChangeFileLines>;
  readonly #shown: (view: LinesView) => void;

  constructor(ask: (from: number) => Promise<ChangeFileLines>, shown: (view: LinesView) => void) {
    this.#ask = ask;
    this.#shown = shown;
  }

  /** Reads the next answer: the first, one more, or the one that failed. Nothing while one is under way or none is left. */
  async read(): Promise<void> {
    const from = this.#next;
    if (this.#closed || from === null || this.#standing === "reading") return;
    this.#stand("reading");
    let answer: ChangeFileLines;
    try {
      answer = await this.#ask(from);
    } catch {
      this.#stand("failed");
      return;
    }
    if (this.#closed) return;
    if (answer.state === "large") this.#stand("large");
    else if (answer.state === "unavailable")
      this.#stand(answer.computer === undefined ? {} : { computer: answer.computer });
    else {
      this.#pages = [...this.#pages, answer.hunks];
      this.#next = answer.next;
      this.#stand(null);
    }
  }

  /** Another file opened: an answer still on its way is of no more use. */
  close(): void {
    this.#closed = true;
  }

  #stand(standing: Standing | null) {
    if (this.#closed) return;
    this.#standing = standing;
    this.#shown({ pages: this.#pages, next: this.#next, standing });
  }
}
