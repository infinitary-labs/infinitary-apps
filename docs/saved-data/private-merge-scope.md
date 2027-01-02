# Private directions and waiting merge approvals

Knowledge keeps the first mate's assessment of a First mate only direction in `direction_merge_scope`, keyed by direction id and revision.
At startup and after a write, the first mate is notified of unmarked revisions.
It can replace a mistaken mark on a current revision, never one on a retired or older revision.
A missing mark holds a waiting app approval and makes new offers ask.
A possible restriction ends that approval.
Neither affects a merge the captain approved by clicking.
Only an unrelated mark excludes that revision from the merge check.
No private words, identifiers or marks go to the author.
The Knowledge migration guard refuses older builds before writing the upgraded collection.

An app approval waiting for its author to reassess the same version keeps `reassess` with its request id,
the facts and approval digest,
the prior receipt row and the reason the earlier recommendation stopped applying.
The request binds the approval and its generation, change, version and current facts.
While present it blocks dispatch, including after a restart.
A valid positive answer replaces the receipt and the permission it cites on that approval.
A superseded request cannot renew one.

A ready batch's existing `waits` entries carry `approval: true` during an approval check.
Entries without this field keep their earlier meaning: a wait for guidance.
Neither stores private scope information.
