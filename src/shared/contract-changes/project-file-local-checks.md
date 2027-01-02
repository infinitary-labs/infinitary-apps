Adds an optional `localChecks`, an ordered list of command lines, to what a repository's own settings file sets (`RepoView.fileSettings.settings` and its `pending` change), and a `localChecks` key to a revision's `projectSettings` lines, whose `to` may now be a list of strings.
Adds the crew's `run_local_checks` tool, whose runs the app records per task and commit, and a `localChecks` state on a settle card's fact strip, which a view without the change shows as any other state, since it reads the strip as host-written HTML.
A home without the change reads a settings file naming `localChecks` as faulty and keeps the settings it last applied, so it runs no local checks.
A view without the change reads a file's settings as a closed set, so a home leaves `localChecks` out of them for it, and leaves out a waiting change that changes the list, which that view could not show before its Apply.
A computer that runs work leaves the local checks' line out of a revision's `projectSettings` for a home without the change, which reads a setting's key as a closed set.
The revision's `projectSettings` now holds up to five lines, one for each key a settings file may set.
