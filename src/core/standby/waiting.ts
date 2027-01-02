/** One change of the stream as the home keeps it until every copy has it. */
export type WaitingChange =
  | {
      kind: "pages";
      seq: number;
      at: number;
      path: string;
      pageSize: number;
      dbPages: number;
      /** The kept file of its packed pages (`ChangeFiles`), and their bytes. */
      file: string;
      bytes: number;
    }
  /** A file of the record changed, appeared or went: its content is read when it is sent. */
  | { kind: "touch"; seq: number; at: number; path: string; bytes: number };

/** How many changes let go stay in the array before it is cut: below this a cut costs more than it frees. */
const CUT_FROM = 1024;

/**
 * The changes no copy may have lost yet, oldest first, their numbers one
 * after another. A task that makes and deletes whole project trees fills it
 * with hundreds of thousands of files, so nothing here goes over the list:
 * the first change and the one after any number are found by their place, and
 * the array is cut only once half of it was let go: a cut moves every change
 * that stays.
 */
export class WaitingChanges {
  private list: WaitingChange[] = [];
  /** Where the first change still waiting stands in `list`. */
  private first = 0;
  private kept = 0;
  /** The newest change any copy was given, or took a full copy as of. */
  private given = 0;
  /** Each file whose newest touch no copy was given yet. */
  private readonly ahead = new Set<string>();

  get length(): number {
    return this.list.length - this.first;
  }

  /** What the changes take: a pages change its kept file, a touch its path. */
  get bytes(): number {
    return this.kept;
  }

  /** The oldest change's number; undefined with none waiting. */
  get oldest(): number | undefined {
    return this.list[this.first]?.seq;
  }

  /**
   * Whether a touch of this file waits that every copy still has ahead of
   * it. The file is read only once that touch is sent, so it carries every
   * change of the file until then and another touch would add nothing.
   */
  carries(path: string): boolean {
    return this.ahead.has(path);
  }

  push(change: WaitingChange): void {
    this.list.push(change);
    this.kept += change.bytes;
    if (change.kind === "touch") this.ahead.add(change.path);
  }

  /** The changes after `seq`, oldest first. */
  *after(seq: number): Generator<WaitingChange> {
    const oldest = this.oldest;
    if (oldest === undefined) return;
    for (let at = this.first + Math.max(0, seq + 1 - oldest); at < this.list.length; at++)
      yield this.list[at] as WaitingChange;
  }

  /**
   * A copy is given every change through `seq`: called before the first of
   * their files is read for it, since one changed after that read needs a
   * touch of its own. A full copy reads every file, so it is given them all.
   */
  give(seq: number): void {
    if (seq <= this.given) return;
    if (seq >= (this.list.at(-1)?.seq ?? 0)) this.ahead.clear();
    else
      for (const change of this.after(this.given)) {
        if (change.seq > seq) break;
        if (change.kind === "touch") this.ahead.delete(change.path);
      }
    this.given = seq;
  }

  /**
   * Lets go of the changes through `seq`, and of the oldest while the rest
   * take more than `most`; answers the kept files they leave behind.
   */
  letGo(seq: number, most: number): string[] {
    const files: string[] = [];
    for (let next = this.list[this.first]; next; next = this.list[this.first]) {
      if (next.seq > seq && this.kept <= most) break;
      if (next.kind === "pages") files.push(next.file);
      else if (next.seq > this.given) this.ahead.delete(next.path);
      this.first += 1;
      this.kept -= next.bytes;
    }
    if (this.first >= CUT_FROM && this.first * 2 >= this.list.length) {
      this.list = this.list.slice(this.first);
      this.first = 0;
    }
    return files;
  }

  /** Lets go of everything, for a stream that begins again at its first number; answers the kept files left behind. */
  clear(): string[] {
    const files: string[] = [];
    for (const change of this.after(-1)) if (change.kind === "pages") files.push(change.file);
    this.list = [];
    this.first = 0;
    this.kept = 0;
    this.given = 0;
    this.ahead.clear();
    return files;
  }
}
