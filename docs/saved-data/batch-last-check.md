# The last check of a batch line

A project's `repos.batch_json` keeps the last check's result for each change in its batch line (`BatchRecord.checked`,
`docs/forge.md`,
"The Batches panel"),
written again after each change's own try.
A record an earlier build saved has none, so its changes read as waiting to be added until the next check.
An older build's schema strips the field on read, so a record it saves loses the result.
An entry with the state `refused` also keeps why the batch cannot take the change (`reason`).
Each entry's state is any text, so a state a later build adds never makes the record unreadable: this build shows that change as waiting to be added.
No database migration or saved-data format revision is needed.
