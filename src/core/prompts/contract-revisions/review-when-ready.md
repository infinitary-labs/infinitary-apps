# A builder's report returns to its reviewer when the builder says it is ready

Part `a-review-when-ready` of INF-11899's approved plan, route host: the host follows its own served rule that a report naming a check-back returns to no reviewer. On Dec 10 a rebuild's reviewer was handed 6 versions while all 17 of its builder's reports named a check-back, and 27 of its 42 rounds read no new code.

What the host now does (`ReportSorting.sortReport`, `Reviews.returnToReview`):

- A builder report naming a check-back returns nothing to its open review, even with a new commit; the next report without one returns the newest version once.
- An effect's lifecycle records (started, succeeded, failed, unknown) are no new validation state for a return: the validation record keeps which state revisions they made (`lifecycleRevisions`, read by `reviewStateRevision`). A new effect request, a new proof run and the captain's answer still return.
- A version already returned is returned once: a second report at the same head, evidence revision and validation state answers `spent`, as a second unchanged answer against a verdict already did. Before, the steer recorded its once name but enqueued regardless, so the reviewer read the same version again.

The once names, the lost-return wait and the captain-decision exceptions are unchanged.

The Firstmate's prompt and tools are unchanged; the fixed context does not grow. Its `report` wake's `spent` line now also follows a second report at a version already returned.

A builder hears in `REVIEW_HANDOFF_NEXT.fix`, its one home, that an effect's started, succeeded or failed record does not return, that progress goes to `note_progress` and never a report, that a report without a check-back hands its newest version to the reviewer so it reports a fix ready once committed even while its own test run continues in the background, and that a check-back report returns nothing even with a new commit while its next report without one returns the newest version. About 75 more words in that handoff.

Served sentences altered (`REVIEW_HANDOFF_NEXT.fix`, a wake, outside the prompt-budget readings):

- Kept, extended: "Commit and report the fix without pushing; the host returns a changed head, evidence revision or validation state directly to your reviewer." now ends ", though not an effect's started, succeeded or failed record."
- Kept, extended: "A report that names a check-back returns to no reviewer, so leave check_back off an answer your reviewer must read;" now reads "A report that names a check-back returns to no reviewer, even with a new commit, and your next report without one returns your newest version, so leave check_back off a fix or answer your reviewer must read;".
