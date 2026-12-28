# Card approvals in the command

`card show` prints `consents` when the home provides it: each entry names the current offer's approval kind, action, recorded scope, and whether it permits one stopped call.
On an open card,
an empty list means the offer has no recorded approval;
an absent field means the home cannot provide this fact for that offer,
including when it is too old to send it, a revision is held, or the card has an approval source this projection cannot describe.
Integration approval cards with one or more held calls and conditional allowance offers report unavailable.
A button can have several entries for the check or gap rows the card asks about; a press approves only ticked rows and is refused if none are ticked.
Closed cards do not carry current-offer approvals.
