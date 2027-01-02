import type { CoreDispatch } from "../../src/core/dispatcher";
import type { PlacedSessions } from "../../src/core/placed/placedSessions";

/**
 * What a test's home is still doing for its computers when it quits. The
 * app's own process ends with its quit; here that process is the test's,
 * which goes on. A turn's end still being taken then copies the task's record
 * and saves its place, each of which makes its folders first, so one that
 * lands after the test's folder was removed brings that folder back.
 */
export class HomeAnswers {
  private readonly answering = new Set<Promise<unknown>>();

  constructor(private readonly placed: PlacedSessions) {}

  /** `dispatch`, with each of its answers followed until it is given. */
  followed(dispatch: CoreDispatch): CoreDispatch {
    return ((...args) => {
      const answer = dispatch(...args);
      this.answering.add(answer);
      const settle = () => this.answering.delete(answer);
      answer.then(settle, settle);
      return answer;
    }) as CoreDispatch;
  }

  /**
   * Resolves once the home writes nothing more for its computers: every
   * answer given, every contact read, every record copied and every place
   * saved. Asked once its connection is closed, so nothing new is asked.
   */
  async finished(): Promise<void> {
    await Promise.allSettled(this.answering);
    await this.placed.settled();
    // Read past `private`: the app never waits for a record's last copy, so it has no call for it.
    for (const { record } of this.placed["placed"].values()) await record["copying"];
    await this.placed.answersWritten();
  }
}
