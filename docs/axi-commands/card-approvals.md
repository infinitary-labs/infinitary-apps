# Card approvals in the command

`card show` prints `consents` when the home provides it: each entry names the current offer's approval kind, action, recorded scope, and whether it permits one stopped call.
On an open card,
an empty list means the offer has no recorded approval;
an absent field means the home cannot provide this fact for that offer,
including when it is too old to send it or a revision is held.
Closed cards do not carry current-offer approvals.
