# A late turn's cut

INF-18587's plan, which the captain approved with the wider cut, after asking that a first mate turn starting after a long quiet "first prune all long tool call responses from the session to make the request much smaller".
On outside issue #2073 a first mate left idle for over an hour read its whole conversation again at full price.

A turn that starts an hour or more after the last request goes on in a cut copy of its conversation (`docs/orchestrator-contract.md`, "A late turn's cut").
What the first mate is now told there, all of it in the conversation or the turn's context and none of it in the fixed context:

- `recovery` (`CUT_RECOVERY`, `src/core/orchestrator/contextRecovery.ts`), once: the older part was shortened, the first mate read all of it in full when it came, what it said and did stands, and a detail a note no longer holds is one command or one task read away.
  It says too that finding no trace of something is no sign it was never read, since an answer can cover tasks its command does not name.
- A note in a long answer's place (`answerNote`, `src/core/session/lateTurnCut.ts`), with the command, when it ran and the answer's length.
- A note at a long crew report's cut (`reportNote`), naming the task to read.
- One line in the place of each earlier context (`STATE_NOTE`).

In two of the plan's four trial runs the first reply after a cut said the model had never read the file, so each note and the recovery lead with the reading.

The state sent with the turn is the compact one a fold already gets (`DELIVERY_COMPACT`), whose words did not change.
Served sentences removed or altered: none.
