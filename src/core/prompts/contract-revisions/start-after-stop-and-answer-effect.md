# A start supersedes an earlier stop, and a missing answer names what took effect

SCR-171's audit of stops and misleading cards, and the captain's choice "Fix the host bug and stop loop":
the next-move check read its own Start card's captain gate as another owner and withdrew that card 60 seconds after raising it, first-mate restarts narrowed the captain's authorized scope so the crewmate stopped again, and an answer-missing wake said nothing took effect after a standing direction was saved. The host self-gate fix is code, not contract text; what the first mate and crewmate are told changes here.

What is now served:

- Every `next-move` wake says to act that turn: start the task, raise one concrete decision card, or record the captain's stop, never ending with it parked. It carries the captain's authorized scope into any start reason or steer without adding a read-only only or no live changes limit unless an unresolved exact review, consent or proof gate requires one, and after one stop-restart without new captain words it raises a card or leaves the task stopped instead of starting a narrower step.
- `update_task`'s `start_now` description and `steer_crewmate`'s description carry the same scope rule for a start after a stop and for any steer.
- The crewmate's line when a task leaves the backlog says an earlier limit or instruction to stop is superseded and the captain's authorized scope carries through to done unless a real blocker, denial or the captain's stop stops it.
- An `answer-missing` wake with actions that already took effect, such as a saved direction `d:` id or a started task, names those actions instead of the opening "Nothing took effect after the captain's message"; the answer is still owed.

Homes: the decision and scope rule are the `next-move` wakes' own (`idleWakes.ts`); `update_task`'s `start_now` rule is its description's own; `steer_crewmate`'s scope rule is its description's own; the supersession rule is `backlogLeftLine`'s alone for the crewmate; the effective-action wording is the `answer-missing` wake's (`captainWakes.ts`). No existing sentence is removed; `ANSWER_MISSING_OPENING` still opens a wake with no action that took effect. The fixed context grows by about 45 tokens in the two tool descriptions (`tests/firstmate-fixed-context.test.ts`).
