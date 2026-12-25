# A task's checks line

The crew summary and the task record word a task's checks whole in the window's language: the state or the counts, how long they have run or took, and what shows on rest.

- The state and the counts are saved facts worded as `taskFactsOf` reads them (`currentCheckStateSaid`, `currentCheckTally`, `CHECK_SAID`, `RUN_CHECK_SAID`).
  The counts are a `[tally]` that stands as the whole fact, with no message around it.
- How long is one message for each reading, `uiTaskFactsChecksIn`, `uiTaskFactsChecksFor` and `uiTaskFactsChecksAfter` (`src/renderer/src/design/core/checksWords.ts`).
  Each places the state and the time itself, since Korean puts the time first.
- The crew summary's row cuts the state's words and never the time, so `checksTimeAround` splits that same message around the state.

The English `checksSpanWords`, `checksRestWords` and `checksDuration` (`src/shared/checksSpan.ts`) word a merge card's strip.
