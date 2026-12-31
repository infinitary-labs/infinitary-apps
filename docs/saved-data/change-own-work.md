# A change's own work

A task's delivery record keeps what each offered version of its change adds by itself (`TaskDelivery.ownWork`,
`src/shared/ownWork.ts`;
`docs/forge.md`,
"A change's own work"):
the newest six offers and every version its merge approval covers.
`keepWork` in `src/core/orchestrator/ownWork.ts` is its one writer.
Each change in a project's `repos.batch_json` carries the record of its version beside it (`BatchChange.work`),
which `Batches.save` writes.

The commits both name stay on `refs/infinitary/own/<task>/<version>/work`,
and `/carried` where a batch takes a different one,
in the project's folder at home until the task closes.
Deleting these refs loses nothing for good:
once git cleans the commits up,
the next pass, combine or count works the change out again and writes the same commits.

A record saved by an earlier build names none.
A change in its line gets one on the first pass,
and the merge card of any other counts its lines as before until its next offer.
An older build's schema strips both fields on read,
and its next save of either record drops them.
No database migration or saved-data format revision is needed.
