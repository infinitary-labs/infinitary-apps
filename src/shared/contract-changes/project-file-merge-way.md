Adds an optional `mergeWay` to a repository (`RepoView.mergeWay`), to the policy patch that saves it, to what a repository's own settings file sets (`RepoView.fileSettings.settings` and its `pending` change) and to the app's own saved values beneath it (`fileSettings.saved`).
A home without the change drops `mergeWay` from a saved patch and writes merge commits, and reads a settings file naming it as faulty, keeping the settings it last applied.
A view without the change reads a file's settings as a closed set, so a home leaves `mergeWay` out of them for it, and leaves out a waiting change that moves it.
A computer that runs work leaves the merge way's line out of a revision's `projectSettings` for a home without the change, which reads a setting's key as a closed set.
