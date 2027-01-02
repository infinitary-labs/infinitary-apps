import type { PlacedSessions } from "../../src/core/placed/placedSessions";

/**
 * What a test's home is still doing for its computers when it quits. The
 * app's own process ends with its quit; here that process is the test's,
 * which goes on. A turn's end still being taken then copies the task's record
 * and saves its place, each of which makes its folders first, so one that
 * lands after the test's folder was removed brings that folder back.
 *
 * It stands under `placed.answer`, where a test's own stand-in goes over it:
 * an answer a test holds back, or never gives, is not the home's to finish.
 */
export class HomeAnswers {
  private readonly answering = new Set<Promise<unknown>>();
  private over = false;

  constructor(private readonly placed: PlacedSessions) {
    const answer = placed.answer.bind(placed);
    placed.answer = ((...asked: Parameters<PlacedSessions["answer"]>) => {
      if (this.over) return Promise.reject(new Error("This home has quit."));
      const given = answer(...asked);
      this.answering.add(given);
      const settle = () => this.answering.delete(given);
      given.then(settle, settle);
      return given;
    }) as PlacedSessions["answer"];
  }

  /**
   * Resolves once the home writes nothing more for its computers: every
   * answer given, every contact read, every record copied and every place
   * saved. Asked once its connection is closed; an answer a test lets go
   * after this is refused, as by a process that has ended.
   */
  async finished(): Promise<void> {
    this.over = true;
    await Promise.allSettled(this.answering);
    await this.placed.settled();
    // Read past `private`: the app never waits for a record's last copy, so it has no call for it.
    for (const { record } of this.placed["placed"].values()) await record["copying"];
    await this.placed.answersWritten();
  }
}
