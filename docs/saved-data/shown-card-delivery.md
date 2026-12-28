# A card brought forward in a message's delivery facts

A message's `captain_asks.delivery_facts` may hold an action entry of kind `shown`:
a card the first mate brought forward with `app_change` show-card, its id in `ref` (`FirstmateAgent.appActionRecorded`; `docs/task-capture.md`, "Answer delivery").
No migration adds it, and a message saved before it reads as it did.
A build that does not know the kind skips that entry and reads the rest (`parseDeliveryFacts` in `src/core/orchestrator/answerDelivery.ts`).
A message such a card answered is marked answered with that card's id once nothing else waits for the first mate, usually as its turn ends (`AnswerDeliveryCheck.finalize`).
An older build that opens the profile afterwards reads it answered;
one that opens it before then reads the message as missing its answer and gives it its one retry.
The profile's format revision stays at 1.
