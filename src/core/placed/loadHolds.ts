/** The line's saved holds, `load/holds.json` under its computer's data folder. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { type Held, heldSchema } from "./loadRunCalls";

export class LoadHolds {
  /** The last save failed; the line refuses until one works (#1536). */
  failure: unknown;
  /** Why the saved holds could not be read at start. Saving would overwrite them, so none is tried. */
  unreadable: string | undefined;

  constructor(private readonly file: string) {}

  /** None where nothing was saved yet, or where what was saved cannot be read (`unreadable`). */
  read(): Held[] {
    try {
      return z.array(heldSchema).parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // Never the error's message: a parse error quotes the file's contents.
      if (code !== "ENOENT")
        // i18n-exempt: part of a refusal the crewmate's command reads, served to a model in English
        this.unreadable =
          code ?? (error instanceof SyntaxError ? "invalid JSON" : "unexpected format");
      return [];
    }
  }

  /** Replaces the file whole, so a failed save leaves the last one. */
  save(holds: Held[]): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.new`;
      writeFileSync(temporary, JSON.stringify(holds), { mode: 0o600 });
      renameSync(temporary, this.file);
    } catch (error) {
      this.failure = error;
      throw error;
    }
    this.failure = undefined;
  }

  /** The words that refuse a call, for this store or for what else stopped the line. */
  refusal(stopped: unknown): string {
    if (this.unreadable)
      // i18n-exempt: a refusal the crewmate's command reads, served to a model in English
      return `The computer's saved load holds could not be read at start (${this.unreadable}); nothing started.`;
    const code = ((stopped ?? this.failure) as NodeJS.ErrnoException).code;
    // i18n-exempt: a refusal the crewmate's command reads, served to a model in English
    return `The computer's load holds could not be kept${code ? ` (${code})` : ""}; nothing started.`;
  }
}
