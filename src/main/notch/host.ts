import { glanceOf } from "@core/phoneGlance";
import { hostPlatform } from "@core/platform";
import { cardsSnapshotSchema } from "@shared/cards";
import { DEFAULT_GLANCE, type Glance, type SavedGlance, savedGlanceSchema } from "@shared/glance";
import { readKeepingUnknown } from "@shared/openLists";
import { taskBoardSchema } from "@shared/tasks";
import { savedFile } from "../cardOverlay";
import { NotchGlance } from "./glance";

/** This computer's own switch for the glance, in a file of its own like the card overlay's. */
export function glanceFile(path: string): { read(): SavedGlance; write(next: SavedGlance): void } {
  return savedFile(path, (value) => savedGlanceSchema.parse(value), DEFAULT_GLANCE, "glance");
}

/** What the glance asks of the app around it, beyond its own windows. */
export type GlanceHostOptions = {
  file: string;
  /** A run with no window, or a desktop other than a Mac or a Windows PC, has no glance. */
  absent: boolean;
  /**
   * Reads the shown first mate's board and cards: the same records the phone's widget is told. `home`
   * names the first mate both came from, or is null when the window switched between the two answers.
   */
  read: () => Promise<{ board: unknown; cards: unknown; home?: string | null }>;
  env: ConstructorParameters<typeof NotchGlance>[0];
  changed: (value: Glance) => void;
};

/** The glance's switch and window, as the rest of the app drives them. */
export class GlanceHost {
  private saved: SavedGlance;
  private readonly glance: NotchGlance | undefined;
  private reading = false;
  private again = false;
  /** Counts the changes of the shown first mate, so a read begun before one is never drawn after it. */
  private epoch = 0;

  constructor(private readonly options: GlanceHostOptions) {
    this.saved = glanceFile(options.file).read();
    this.glance = options.absent ? undefined : new NotchGlance(options.env);
    this.glance?.setOn(this.saved.on);
    if (this.saved.on) this.refresh();
  }

  current(): Glance {
    return { on: this.saved.on && !this.options.absent, absent: this.options.absent };
  }

  set(next: SavedGlance): Glance {
    if (this.options.absent) return this.current();
    this.saved = next;
    glanceFile(this.options.file).write(next);
    this.glance?.setOn(next.on);
    if (next.on) this.refresh();
    this.options.changed(this.current());
    return this.current();
  }

  /** The window shows another first mate now: a read still out is for the old one, so it is dropped and read again. */
  homeChanged(): void {
    this.epoch += 1;
    // What is drawn is the old home's: its rows go at once, and stay gone if the new home's read is slow or fails.
    this.glance?.forget();
    this.refresh();
  }

  /** A card or a board change reached the windows: read the two records once more, never while one read is out. */
  refresh(): void {
    if (!this.glance || !this.saved.on) return;
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    const epoch = this.epoch;
    void this.options
      .read()
      .then(({ board, cards, home }) => {
        if (home === null || epoch !== this.epoch) {
          this.again = true;
          return;
        }
        const tasks = readKeepingUnknown(taskBoardSchema, board);
        const stack = readKeepingUnknown(cardsSnapshotSchema, cards);
        if (tasks.success && stack.success)
          this.glance?.update(glanceOf(tasks.data, stack.data, Date.now()));
      })
      .catch(() => undefined)
      .finally(() => {
        this.reading = false;
        if (this.again) {
          this.again = false;
          this.refresh();
        }
      });
  }

  /** Draws again what is already read, as when the call's chip comes or goes. */
  redraw(): void {
    this.glance?.redraw();
  }

  /** A new card's notification words: whether the glance took them for a pop. */
  pop(
    notice: {
      title: string;
      /** The first mate it is from, when a person keeps several (the notification's subtitle). */
      subtitle?: string | undefined;
      body: string;
      cardId?: string | undefined;
      opening?:
        | ((then?: (restarted: boolean) => void | Promise<void>) => Promise<boolean>)
        | undefined;
    },
    lost: () => void,
  ): boolean {
    return this.glance?.pop(notice, lost) ?? false;
  }

  dispose(): void {
    this.glance?.dispose();
  }
}

/** A Mac and a Windows PC have the glance. */
export function glanceAbsent(windowless: boolean): boolean {
  return windowless || (hostPlatform() !== "darwin" && hostPlatform() !== "win32");
}
