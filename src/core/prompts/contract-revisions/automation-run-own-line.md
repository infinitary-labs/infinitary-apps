# Each automation run keeps its own found line

From issue #2424, kept in this change after the rest of the run-outcome work was split out: one first mate turn that served several automation runs wrote the turn's closing words as every run's found line, and linked every run to every card the turn touched.

The `schedules` guide, read before `schedule_prompt`, no longer says closing words are always the found line.
It says they are the found line only when the turn served one run and no message, and that otherwise each run keeps a line from its own tasks and cards.
In `withAskAttribution`, `emit_card` now also shares the existing multi-run and mixed-source origin refusals (`severalRunsRefusal`, `unnamedRunRefusal`, and `unknownOriginRefusal` omitting non-passing calls), reusing the existing refusal wording with zero new prompt tokens.

Home: the `schedules` guide, the one place the first mate reads how a run's history keeps what it found.
The longer sentence adds about 25 tokens, and only when that guide is read, not in the fixed context.

Served sentences removed or altered (`node scripts/served-sentences.ts`): none in the fixed prompt or tool descriptions, since the guide is read only before `schedule_prompt`.
The one altered sentence, marked kept because it now says when closing words are the line and what the other runs keep:

- Before: Closing words are its found line.
- After: Closing words are the found line only when the turn served one run and no message; otherwise each run keeps a line from its own tasks and cards.
