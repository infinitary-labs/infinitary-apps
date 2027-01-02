# The record's copy brings a session's helpers home in orders of their own

A computer that runs work keeps the conversations and facts files of the helpers a Claude session started in its task's record, under `sessions/<session>/subagents/` (#2867).
`inf:session:copy` leaves those files out of its ordinary answer and says `helpers: true` when the record holds any, since one order names at most 1,024 files and a session can start more helpers than that.
It takes an optional `helpers` with a range of names, `after` and `through`, and then answers only the helpers' files in that range: a conversation from where the home's copy ends, and a facts file whole when its `digest` in `from` is not that of the computer's.
`helpers.held` has the computer first copy what Claude Code still holds of that task's helpers into the record, which a home asks for each task's record after both sides have the change.
The answer says `heldShort: true` when some of it could not be read or copied there, and the home then asks that computer again at its next contact.
A home sends `helpers` only to a computer that lists this change or said `helpers: true`.
A computer without the change keeps no helper, so a home gets none from it and names any it holds as it names every other file.
An older home reads no `helpers` in the answer and gets no helper.
