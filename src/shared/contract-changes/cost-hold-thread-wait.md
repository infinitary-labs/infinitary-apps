# Cost holds on card threads

A task's `WorkPosture` can carry `costWait`, which says whether to start the stopped task from the backlog or answer its cost-limit card.
Older views ignore this optional field and keep using the posture's state and reason.
