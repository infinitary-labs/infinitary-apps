# A review waits until its builder is taken up again

A computer that comes back takes its conversations up one at a time, so a review there can be ready before its builder is (`docs/helper.md`, "Independent reviews").
The review's lane then holds as if its own computer were out of reach, and its waiting messages stay on it.
`ReviewReads.awaitsBuilder` decides that, and `CrewFacts.laneHold` reads it.
A turn can already have begun when the builder stops being ready, at its start or while the builder is read.
It ends before its model hears anything, and its messages go back unspent (`BuilderNotTakenUp`).
Taking the builder up sweeps its open review's lane (`CrewSessionPlacement.placedSettled`), and the inbox tick does the same if that step is missed.
A first assignment is already prepared and does not wait.
A review of a closed builder does not wait either, since that conversation may never be taken up again.
