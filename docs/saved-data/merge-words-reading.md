# What a direction says about merging

Earlier builds keep a direction's merge and risk readings in `decisions` rows of kind `merge-reading`:
`wake` holds the direction's id,
`rule` a hash of its words and the question's version, such as `words3`,
and `verdict` one of `permits`, `permits-bans-some`, `permits-elsewhere`, `asks`, `bans-some`, `bans-all`, `nothing` and `unsure`.
It uses columns the table already has, so no migration adds it and the format revision stays 1.
The current merge gate treats those rows as history, never as permission or a reason to ask another model.
An older build looks rows up by its own question's version, so it never takes one of these for a risk radar reading.

A merge answer's `digest` may carry `account`, a short hash of the host and account the merge would show, beside its other parts.
An answer saved before it has none and names no account among what changed.

A merge answer recorded for a task set at its start to merge may carry three more reasons in `start.hold`:
`unpermitted`, where the cited direction's words do not permit merges,
`elsewhere`, where they permit merges only into a branch other than the project's main line,
and `banned`, where another direction forbids this one.
An older build cannot read a reason it does not know, so it drops the answer's `start` and reads the rest of the row.
A banned answer names the ban as its choice too, so an older build still leaves that merge to the person.

An earlier answer names all three questions' versions, such as `merge17+reading11+words3`.
It cannot stand in for [the author's recommendation](../saved-data-compatibility.md#a-merge-answers-card-words-and-facts).
