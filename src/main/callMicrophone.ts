import { readFile } from "node:fs/promises";
import { writePrivateFile } from "@core/secrets/custody";
import { type MicrophoneChoice, microphoneChoiceSchema } from "@shared/callMicrophone";

/**
 * The microphone picked for calls (docs/live-voice/the-microphone.md), kept
 * in one file of this computer's own, whichever first mate its window
 * follows: a device's id is made for this app on this computer and names
 * nothing anywhere else. The one writer of that file. A file that cannot be
 * read is a new profile's: the computer's input.
 */
export class CallMicrophoneStore {
  /** Undefined until the file is read or a pick is made, whichever comes first. */
  private choice: MicrophoneChoice | null | undefined;
  private readonly loaded: Promise<void>;
  /** Saves run one after another, so the file ends with the last pick. */
  private saved: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(choice: MicrophoneChoice | null) => void>();

  constructor(private readonly path: string) {
    this.loaded = read(path).then((kept) => {
      if (this.choice === undefined) this.choice = kept;
    });
  }

  async current(): Promise<MicrophoneChoice | null> {
    await this.loaded;
    return this.choice ?? null;
  }

  /** Every page hears the pick at once; the answer waits until it is saved. */
  async pick(choice: MicrophoneChoice | null): Promise<MicrophoneChoice | null> {
    this.choice = choice;
    this.saved = this.saved.then(() =>
      writePrivateFile(this.path, JSON.stringify(choice)).catch((error: Error) => {
        // Calls still use the pick for this run.
        console.warn(`[call microphone] could not save: ${error.message}`);
      }),
    );
    for (const listener of this.listeners) listener(choice);
    await this.saved;
    return choice;
  }

  subscribe(listener: (choice: MicrophoneChoice | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

async function read(path: string): Promise<MicrophoneChoice | null> {
  try {
    return microphoneChoiceSchema.nullable().parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return null;
  }
}
