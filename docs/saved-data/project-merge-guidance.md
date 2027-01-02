# A reply while a project-approved merge waits

For a yes under the project setting with no applicable direction, `projectGuidanceSha` keeps the same context without the captain's words.
Only a standing approval for that offer can use it, when the captain's newer words carry guidance marks.
Those words hold the merge until the author declares that the work is unchanged; changed work ends the approval.
The latest declaration records `guidance.wordsSha` for the words it covered.
A later change to those words or a missing digest still requires a new offer.

Both digests are optional fields in existing JSON records; no migration is needed.
An older build ignores them.
