# A step the captain put off reads as asking nothing, and showing its card asks again

A step only the captain can do, left with Not now, still read as waiting on them in Tasks, in its counts and to the first mate, and bringing its closed card forward opened it read-only, so a rule set to show it again never asked them.
Issue #734 says what Waiting on you means: a decision or an action is ready for them now.

What the first mate is now served:

- The context block's task index gives such a step the status `open` instead of `waiting on you`, ranks it with other open rows, and leaves it out of the project's `waiting_on_you`.
- A task read's `waiting` for such a step names what brings its card back, or says "Put off · nothing is set to bring its card back", in the words its Tasks row uses.
- `show-card` on such a step's closed card puts it up again with its choices, and every other closed card still comes back read-only. The action's own line says so, and so does the note beside `open_cards`.
- Both add that a card marked ended may come back as it stands instead: one the captain had put aside does, and one still on the stack comes back read-only (`inf:cards:show` in `src/core/dispatcher.ts`). They say may and give no reason, since nothing an agent reads tells the two apart (`docs/card-authoring.md`, "What you left on a card that ended").
- A step whose Run in Terminal is still out keeps `waiting on you` in both.

Homes: `stepAsksCaptain` and `stepStateShown` (`src/shared/stepWaits.ts`) decide it for every reader through `askingDecision` (`src/core/tasks/taskHolds.ts`); the read is `decisionGateWords` (`src/core/tasks/taskQuery.ts`); the action's line is `show-card` (`src/shared/cardMoveActions.ts`) and its move `presentPutOffStep` (`src/core/orchestrator/cardRequiredActions.ts`).
This replaces the last served point of `held-step-asks-nothing.md`.
The context note grows by about twenty tokens and the action's line by about thirty.

Served sentences removed or altered (`node scripts/served-sentences.ts` lists none, since the budget reading serves neither the context note nor an action's line):

1. context block, note beside `open_cards`
   - Before: it lists open and closed cards, and show-card brings a closed one back read-only.
   - After: it lists open and closed cards, and show-card brings a closed one back read-only, or a step they put off with its choices; a card marked ended may come back as it stands instead.
   - Mark: kept, with the step and the ended card added.
2. action `show-card`
   - Before: A card waiting for a merge or its author's answer stays off the stack until then; a closed card comes back read-only.
   - After: A card waiting for a merge or its author's answer stays off the stack until then; a closed card comes back read-only, except a step the captain put off, whose card goes up again with its choices; a card marked ended may come back as it stands instead.
   - Mark: kept, with the step and the ended card added.
