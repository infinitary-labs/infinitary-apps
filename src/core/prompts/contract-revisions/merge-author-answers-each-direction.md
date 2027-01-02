A standing direction that says to always ask about Careful work did not stop a merge its crewmate recommended under another direction (issue 4137).
The app's private answer to a merge offer now asks the crewmate what each current direction leaves to the person: this merge, Careful work or nothing.
The app compares those answers with the task's care, so a passed Careful review never stands in for the click a direction asks for, and a direction left unanswered asks.
A direction that asks only under another condition, such as until a review passes, is answered for that merge alone.
The rule's one home is that answer (`MergeFactsNeeded`, `src/core/orchestrator/mergeDirections.ts`); the `merge_source` parameter names the new part in a few words, and the first mate is told nothing new.
