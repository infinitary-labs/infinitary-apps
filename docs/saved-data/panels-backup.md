# The panels backup record

`panels-backup.json` in the data folder keeps what the backup knows:
the attached repository,
this install's id,
the workspace's first commit,
this computer's branch segment and how the last push went.
It is read once at start and written whole,
so a file an older or newer build left in another shape reads as no attach,
and the captain attaches again;
nothing is lost that the repository does not still hold.
It follows a home move with the rest of the record, and the new computer's hardware gives it its own branch.
An attached workspace lists the app's own files in `.git/info/exclude` and no longer tracks them;
a build that never knew of the backup leaves that file as it was,
and the next attach untracks them again.
