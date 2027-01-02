# The branches of merged changes

A project's `repos.batch_json` lists the branch of each change its batches merged,
until that branch is gone where the project lives (`BatchRecord.landedBranches`,
`docs/forge.md`,
"Branches of merged changes").
A record an earlier build saved has no list, so the branches of earlier merges are never deleted.
An older build's schema strips the list on its next save, and the branches it named then stay.
No database migration or saved-data format revision is needed.
