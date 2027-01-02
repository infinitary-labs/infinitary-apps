# A turn's usage says which record opens the turn

A model turn's usage adds an optional `opensTurn`, set on the first usage record of a Claude turn's own conversation, with `jobEnded` when the client began that turn itself because a background job ended.
A turn a newer client goes on with after its answer, because a background subagent ended, sets it again on that answer's first record.
A home keeps what woke the turn on that record of its usage ledger, and on no other.
An older computer that runs work sends no mark, so its Claude turns name no wake, as before.
An older home ignores the field.
