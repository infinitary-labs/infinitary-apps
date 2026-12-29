Open cards on `inf:cards:list`, the `inf:cards` push and rows on `inf:cards:places` carry optional `consents`, with the current offer's recorded approval kind, action, complete scope and whether it permits one stopped call.
An empty list means no approval was recorded for the shown offer; an absent field means the home cannot provide this fact for that offer, including when a revision is held, the home predates this change, or a recorded approval source cannot be fully described.
Integration and Secrets approval cards, conditional allowance offers, merge and send-for-review cards, and cards with buttons that sign in, pay, open a secret, or grant a consent report unavailable.
Merge cards report unavailable even when an after-merge step names what the merge click allows.
A button can have several entries for the check or gap rows the card asks about; a press approves only ticked rows and is refused if none are ticked.
Ended cards have no approval entries.
Older strict desktop views receive cards without this field.
