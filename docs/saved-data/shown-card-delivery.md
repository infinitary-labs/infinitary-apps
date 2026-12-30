# A card brought forward in a message's delivery facts

A message's `captain_asks.delivery_facts` may hold an action entry of kind `shown`:
a card the first mate brought forward with `app_change` show-card, its id in `ref` (`appChangeNotes` in `answerDelivery.ts`; `docs/task-capture.md`, "Answer delivery").
It is written only for a card the captain can see after the move: one on the stack or ended, or a closed card, which has no place.
A card that stays off the stack, waiting for its merge or its author's answer, writes no entry.
The same facts may hold `answerReadAt`,
a number of milliseconds since the epoch:
when a later turn last read an answer the message waited on (`AnswerDeliveryCheck.adopt`;
`docs/task-capture.md`,
"Waiting for an answer").
A `shown` entry older than it no longer answers the message.
No migration adds either, and a message saved before them reads as it did.
A build that does not know them skips that entry and that field and reads the rest (`parseDeliveryFacts` in `src/core/orchestrator/answerDelivery.ts`);
when such a build writes the message's facts again, it drops both, and the message reads on a newer build as it did on that one.
A message such a card answered is marked answered with that card's id once nothing else waits for the first mate, usually as its turn ends (`AnswerDeliveryCheck.finalize`).
An older build that opens the profile afterwards reads it answered;
one that opens it before then reads the message as missing its answer and gives it its one retry.
The profile's format revision stays at 1.
