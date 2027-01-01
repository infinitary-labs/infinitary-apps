# A review's move after its builder is asked again by the app

An open independent review that passed the code and waits for the live proof now moves with the task it reviews: once the task's move commits, the app asks the review's own move to the same computer.
That move can still be refused, fail while crossing or be cut off by a quit, and the app then keeps it waiting and tries it again by itself, since the task it reviews already moved.

What the first mate is now told:

- The `computer-move-unfinished` wake for such a review's move says it is an independent review going along with the task it reviews, which already moved there; that the app asks its move again by itself and its messages wait until it lands; and that nothing is owed to the captain unless they ask about it. It no longer tells the first mate to ask again with `move`, which refuses a review's move.
- The first mate hears that wake once for each new reason the review's move did not go, whether its computer refused it at its safe pause, its working copy could not be packed or its crossing failed; the app tries it again no sooner than 15 minutes later.
- A crewmate whose move now waits for its independent review, found unable to go at the move's safe pause, gets the `computer-move-ended` wake once with `waits`: its move to that computer waits for the reason given, it stays where it is, and the heavy runs that left the line for the move, if any, have their places back there; a run refused while the move waited runs again then.
- The answer to `move` for a task whose move already waits names what the move still waits for and why its last try did not go, such as a pack that failed or a destination that did not answer.

No served sentence of the fixed text changes.
