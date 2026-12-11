# A Careful builder's report whose work still runs starts no review

INF-11936, a follow-up the review of INF-11907 filed: the report sort's row 0e woke the first mate to start a Careful review whenever the builder's committed version had no review open and no pass covering it, with no exception for a check-back, unlike row 0c above it. A builder that committed early and reported "tests still running, check back in 20 minutes" had its in-progress version reviewed. INF-11907 stops such a report from handing a version to an open reviewer; this is the same rule for starting the first review.

What the host now does (`sortReport` row 0e, `workStillRuns`, `ReportSorting.reportWake`):

- A Careful builder's report that names a check-back, or a turn's closing words while a row 3 witness moves, no longer wakes the first mate under row 0e. The builder's next report without either wakes it for the newest committed version, as before.
- The open review's return (`ReportSorting.answers`) and row 0e now read the same predicate, `workStillRuns`, so a report that returns nothing to a reviewer also starts no review.

The Firstmate's prompt and tools are unchanged; the fixed context does not grow. Its `report` wake gains one line, served only when another row still wakes on such a report, such as `needs_firstmate` beside a check-back, at the turn's end or in a mid-turn relay: "It is Careful work committed at <sha>, and no passed review covers that version and no review of the task is open, but this report names a check-back or closes a turn while the builder's work still runs, so the builder is not done with that version. Start no review now: the builder's next report without a check-back wakes you to start it." When a review's start was refused, it names that review to start then instead of filing another. Before, such a wake asked the first mate to start the review with `review_of` at that version.

Home: the new line is the report wake's only (`carefulUnreviewedText`). The care guide's sentence, which starts a review when a builder's report wake says its Careful work is committed with no review open, keeps its one home and its words.

No served sentence is removed or altered: the plain row 0e words, the crew status line and the care guide are unchanged, and the wake is outside the prompt-budget readings.
