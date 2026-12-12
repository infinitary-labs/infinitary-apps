# A busy turn that stays quiet climbs the idle ladder to the stall card

On December 11 a crewmate's turn sat in an open call whose job had already ended. The first mate heard one quiet wake at 20 minutes and answered it "Nothing needed"; nothing then repeated the wake, and the captain was asked nothing until a separate task's card led to an interrupt 83 minutes after the job ended. The approved plan for noticing stuck tasks, part 3, built here, gives a busy quiet turn the idle ladder's rungs. The captain's choice on that plan: the first mate decides interruptions, with no automatic kill.

What the first mate is now told:

- The `quiet` wake repeats at 50 minutes, saying it is the second time, when no steer, interrupt or hold followed the first. The wake that went once after the turn's second hour is gone, folded into this ladder (the `long-turn` wake no longer exists).
- At 80 minutes, if the repeat or an action of the first mate went unanswered, the host raises the stall card for the captain (Interrupt and nudge, Back to backlog, Discard). The first mate hears nothing more for that turn.
- `update_task` `hold` accepts a task whose turn is running, with the expected end as its time. The repeat and the card wait until then; one `hold-missed` wake goes if the turn has been quiet for 20 minutes by that time; the `work-stopped` wake still goes while held; `hold` null lifts it. The hold lasts until the turn ends.
- The first mate's stall rule says to hold a quiet turn only when the work it waits on has an end it can name.

Homes: the ladder runs on the home from events it already reads, so it needs nothing of a computer that runs work. The fixed context grows by about 60 tokens (the hold sentence and the stall rule's addition).

Served sentences altered (`node scripts/served-sentences.ts`), marked:

1. First mate prompt, the quiet or work-stopped wake rule: kept. It still says to take a read-only look, or interrupt and steer, and never to dismiss the wake on the job's length; it gains "or, when you can name when the turn will end and why, update_task hold its running turn until then" with what the hold pauses.
2. Tool `update_task`, `hold`: kept. It still holds started idle work for time, an outside event or an app update; it gains "or a running turn until its expected end".
