# A busy turn that stays quiet climbs the idle ladder to the stall card

On December 11 a crewmate's turn sat in an open call for 21 minutes after its work had ended. The first mate heard one quiet wake at 20 minutes and one at 2 hours; nothing repeated a wake that was brushed off, and the captain was never asked. INF-7's approved plan, part 3, built here, gives a busy quiet turn the idle ladder's rungs. The captain's choice on that plan: the first mate decides interruptions, with no automatic kill.

What the first mate is now told:

- The `quiet` wake repeats at 50 minutes, saying it is the second time, when no steer, interrupt or hold followed the first. The wake that went once at 2 hours is gone, folded into this ladder (the `long-turn` wake no longer exists).
- At 80 minutes, if the repeat or an action of the first mate went unanswered, the host raises the stall card for the captain (Interrupt and nudge, Back to backlog, Discard). The first mate hears nothing more for that turn.
- `update_task` `hold` accepts a task whose turn is running, with the expected end as its time. The repeat and the card wait until then; one `hold-missed` wake goes if the turn is still quiet at that time; the `work-stopped` wake still goes while held; `hold` null lifts it. The hold lasts until the turn ends.
- The first mate's stall rule says to hold a quiet turn only when the work it waits on has an end it can name.

Homes: the ladder runs on the home from events it already reads, so it needs nothing of a computer that runs work. The fixed context grows by about 60 tokens (the hold sentence and the stall rule's addition).
