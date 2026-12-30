import { insertVoiceTranscript } from "./voiceInput";

/** A draft that dictated words are written into. */
export type DraftTarget = {
  read: () => { text: string; caret: number | null };
  /** Puts up the draft and its caret, in view. The focus stays where the person has it. */
  write: (text: string, caret: number) => void;
  /** Puts the focus back in the draft, with the caret where it stands. */
  focus: () => void;
};

/** One piece's words, whether Whisper wrote them, and how many of their characters the person made their own. */
type Piece = { words: string; read: boolean; theirs: number };

/**
 * One recording's words in a draft (docs/composer.md, "Voice"). They stand
 * in one place that is written again as more are heard and as Whisper
 * corrects them, while the person's typing around them moves that place
 * along. Words the person edits, sends or deletes are theirs from then on,
 * and later ones go in at the caret.
 */
export class DictatedDraft {
  private readonly pieces: Piece[] = [];
  /** The draft as it was last written, and where this recording's words are in it, with the spaces put around them. */
  private place: { text: string; start: number; end: number } | null = null;
  private closed = false;

  constructor(private target: DraftTarget) {}

  /** Puts in what the live model has heard so far of a piece. Once Whisper's words are in, it is late, and dropped. */
  hear(piece: number, words: string): boolean {
    return this.show(piece, words, false);
  }

  /** Puts in a piece's words as Whisper reads them. Answers whether any of the recording's words are in the draft. */
  put(piece: number, words: string): boolean {
    return this.show(piece, words, true);
  }

  private show(index: number, words: string, read: boolean): boolean {
    this.follow();
    // A piece nobody spoke in has no words to put, and the ones after it still do.
    while (this.pieces.length <= index) this.pieces.push({ words: "", read: false, theirs: 0 });
    const piece = this.pieces[index] as Piece;
    const gone = this.closed && !this.place;
    const settled = read ? piece.theirs > 0 : piece.read;
    if (!gone && !settled) {
      Object.assign(piece, { words, read });
      this.write();
    }
    return this.place !== null;
  }

  /** The recording is over, or its words were sent: from now on they only change where they still stand. */
  close(): void {
    this.follow();
    this.closed = true;
  }

  /** Takes the words back out, except those the person has made their own. */
  takeBack(): void {
    this.follow();
    for (const piece of this.pieces) piece.theirs = piece.words.length;
    this.write();
    this.close();
  }

  /** The draft is leaving the page, if it is this one: later words go to `target`. */
  move(from: DraftTarget, target: DraftTarget): void {
    if (this.target !== from) return;
    this.follow();
    this.handOver();
    this.target = target;
  }

  focus(): void {
    this.target.focus();
  }

  private handOver(): void {
    for (const piece of this.pieces) piece.theirs = piece.words.length;
    this.place = null;
  }

  /** Finds the words again after the person typed since the last write. */
  private follow(): void {
    if (!this.place) return;
    const { text, start, end } = this.place;
    const now = this.target.read().text;
    if (now === text) return;
    let from = 0;
    const shorter = Math.min(text.length, now.length);
    while (from < shorter && text[from] === now[from]) from++;
    let to = text.length;
    const moved = now.length - text.length;
    while (to > from && to + moved > from && text[to - 1] === now[to + moved - 1]) to--;
    const words = text.slice(start, end).trim();
    const first = text.indexOf(words, start);
    if (from >= first + words.length) {
      this.place = { text: now, start, end: Math.min(end, from) };
    } else if (to <= first) {
      this.place = { text: now, start: Math.max(start, to) + moved, end: end + moved };
    } else {
      // An edit before the words and one after them read as one that spans them.
      const at = now.indexOf(words, from);
      if (at >= 0 && at + words.length <= to + moved)
        this.place = { text: now, start: at, end: at + words.length };
      else this.handOver();
    }
  }

  private write(): void {
    const words = this.pieces
      .map(({ words, theirs }) => words.slice(theirs).trim())
      .filter(Boolean)
      .join(" ");
    const { text, caret } = this.target.read();
    if (!this.place && !words) return;
    const at = Math.min(caret ?? text.length, text.length);
    const { start, end } = this.place ?? { start: at, end: at };
    const next = insertVoiceTranscript(text.slice(0, start) + text.slice(end), start, words);
    this.place = words ? { text: next.text, start, end: next.caret } : null;
    if (next.text === text) return;
    // A caret after the words moves along with their end; one before them stays.
    this.target.write(next.text, at >= end ? at + next.caret - end : Math.min(at, next.caret));
  }
}
