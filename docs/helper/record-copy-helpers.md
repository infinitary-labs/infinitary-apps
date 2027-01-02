# A record's helpers come home in orders of their own

The conversations and facts files of the helpers a Claude session started (`docs/task-retention.md`,
"Helpers' conversations") come home after the rest of their record,
from a computer that lists `record-copy-helpers` (`RecordHelpers`,
`src/core/placed/recordHelpers.ts`;
#2867).
An ordinary answer leaves them out and says that the record holds some.
Every copy but a live one then asks for them, a range of names at a time, so a session with more helpers than one order may name files comes home whole.

A turn's end does not wait for them, and a session's release does.
A conversation goes on from where the home's copy ends, and a facts file comes whole when the home's is another.
None is written for a session whose own conversation is not at the home, so a purged record is not made again.
Once after the update, the home asks for the helpers of every task that computer holds, closed ones included, and that computer first copies what its Claude folders still hold of them.
One that fails holds back no other task's, and the home asks again at each contact until none does.

A computer from before the change keeps no helper, so none comes home from it until it updates.
