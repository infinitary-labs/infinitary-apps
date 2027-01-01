# Questions read and still worked on

A question its crewmate read keeps the task open past an older answer while that crewmate's work goes on,
such as a background job, a check-back or a fresh conversation it asked for (`docs/task-capture.md`, "How a message ends").
`ReadQuestions` alone writes it as a row of `inbox_once` on the task's id (`src/core/storage/readQuestions.ts`):
`question-read:` and the question's sender and card as JSON, with when it was read.
No migration adds it, and the profile's format revision stays the same.
The rows go when a turn ends with nothing left running and no fresh conversation to follow, and when the task closes (`InboxStore.purgeTask`).
A profile without them reads as no such question.
An older build never reads them, so there Done closes the task as it did before.
