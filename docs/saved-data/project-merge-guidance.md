# A reply while a project-approved merge waits

An offer's fact digest keeps its destination, project origin and batch route apart from the review, care, account and schedule. A project approval can survive changes to the latter without a direction to apply. An older receipt uses the combined digest when available.
Only a standing approval for that offer can use it, when the captain's newer words carry guidance marks.
Those words hold the merge until the author declares that the work is unchanged; changed work ends the approval.
The latest declaration records `guidance.wordsSha` for the words it covered.
A later change to those words or a missing digest still requires a new offer.

The digests are optional fields in existing JSON records; no migration is needed.
An older build ignores them.
